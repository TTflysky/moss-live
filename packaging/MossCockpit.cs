// MOSS 驾驶舱 — Windows launcher / tray app (.NET Framework 4, C# 5 compatible)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace MossCockpit
{
    static class Program
    {
        public const string AppTitle = "MOSS 驾驶舱";
        public const string MutexName = "Local\\MossCockpitApp_SingleInstance";

        [STAThread]
        static void Main()
        {
            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // Already running: open another cockpit window and exit.
                    try
                    {
                        Dictionary<string, object> cfg = ConfigStore.Load();
                        if (cfg != null) Browser.Open(ConfigStore.Port(cfg), ConfigStore.Token(cfg));
                    }
                    catch { }
                    return;
                }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                AppContext ctx = new AppContext();
                Application.Run(ctx);
            }
        }
    }

    static class Paths
    {
        public static string Root { get { return AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'); } }
        public static string AgentDir { get { return Path.Combine(Root, "app\\desktop"); } }
        public static string ConfigPath { get { return Path.Combine(AgentDir, "config.json"); } }
        public static string ExampleConfig { get { return Path.Combine(AgentDir, "config.example.json"); } }
        public static string AgentScript { get { return Path.Combine(AgentDir, "moss-pc-agent.mjs"); } }
        public static string NodeExe { get { return Path.Combine(Root, "runtime\\node.exe"); } }
        public static string LogDir { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MossCockpit", "logs"); } }
        public static string LogFile { get { return Path.Combine(LogDir, "launcher.log"); } }
        public static string AgentLog { get { return Path.Combine(LogDir, "agent.log"); } }
        public static string EdgeProfile { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MossCockpit", "edge-profile"); } }
        public static string IconFile { get { return Path.Combine(Root, "moss-cockpit.ico"); } }
    }

    static class Log
    {
        static readonly object gate = new object();
        public static void Write(string msg)
        {
            try
            {
                Directory.CreateDirectory(Paths.LogDir);
                lock (gate) { File.AppendAllText(Paths.LogFile, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "  " + msg + "\r\n", Encoding.UTF8); }
            }
            catch { }
        }
    }

    static class ConfigStore
    {
        static JavaScriptSerializer ser = new JavaScriptSerializer();
        public static Dictionary<string, object> Load()
        {
            try
            {
                if (!File.Exists(Paths.ConfigPath)) return null;
                string raw = File.ReadAllText(Paths.ConfigPath, Encoding.UTF8);
                return ser.Deserialize<Dictionary<string, object>>(raw);
            }
            catch (Exception ex) { Log.Write("config load failed: " + ex.Message); return null; }
        }
        public static object Get(Dictionary<string, object> d, string key)
        {
            object v; if (d != null && d.TryGetValue(key, out v)) return v; return null;
        }
        public static Dictionary<string, object> Dsh(Dictionary<string, object> cfg)
        {
            object d; if (cfg != null && cfg.TryGetValue("dsh", out d) && d is Dictionary<string, object>) return (Dictionary<string, object>)d;
            return new Dictionary<string, object>();
        }
        public static int Port(Dictionary<string, object> cfg)
        {
            try { object v = Get(cfg, "port"); if (v != null) return Convert.ToInt32(v); } catch { }
            return 8788;
        }
        public static string Token(Dictionary<string, object> cfg)
        {
            object v = Get(cfg, "token"); return v == null ? "" : Convert.ToString(v);
        }
        public static bool IsComplete(Dictionary<string, object> cfg)
        {
            if (cfg == null) return false;
            if (string.IsNullOrEmpty(Token(cfg))) return false;
            Dictionary<string, object> dsh = Dsh(cfg);
            object cmd = Get(dsh, "command");
            return Equals(Get(dsh, "enabled"), false) || (cmd != null && !string.IsNullOrEmpty(Convert.ToString(cmd)));
        }
        public static string RandomToken()
        {
            byte[] b = new byte[12]; using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider()) { rng.GetBytes(b); }
            string s = BitConverter.ToString(b).Replace("-", "").ToLowerInvariant(); return s;
        }
        public static void SaveFromForm(ConfigValues v)
        {
            Dictionary<string, object> cfg = new Dictionary<string, object>();
            if (File.Exists(Paths.ConfigPath)) {
                cfg = Load();
                if (cfg == null) throw new InvalidDataException("无法读取原配置，请先检查 config.json");
            }
            if (!cfg.ContainsKey("host")) cfg["host"] = "0.0.0.0";
            cfg["port"] = v.Port; cfg["token"] = v.Token; cfg["workspace"] = v.Workspace;
            if (!cfg.ContainsKey("allowShell")) cfg["allowShell"] = false;
            if (!cfg.ContainsKey("ffmpegPath")) cfg["ffmpegPath"] = "";
            Dictionary<string, object> dsh = Dsh(cfg);
            dsh["enabled"] = v.DshCommand.Length > 0; dsh["command"] = v.DshCommand; dsh["profile"] = v.Profile;
            dsh["modelMode"] = v.Voice ? "voice" : v.Custom ? "custom" : "follow";
            dsh[v.Voice ? "voiceProvider" : "provider"] = v.Provider;
            dsh[v.Voice ? "voiceModel" : "model"] = v.Model;
            dsh[v.Voice ? "voiceEffort" : "reasoningEffort"] = v.Effort;
            if (!dsh.ContainsKey("maxTokens")) dsh["maxTokens"] = 8192;
            dsh["cwd"] = v.Workspace;
            if (!dsh.ContainsKey("timeoutMs")) dsh["timeoutMs"] = 420000;
            if (!dsh.ContainsKey("approvalPolicy")) dsh["approvalPolicy"] = "never";
            cfg["dsh"] = dsh;
            string json = ser.Serialize(cfg);
            Directory.CreateDirectory(Paths.AgentDir);
            string temp = Paths.ConfigPath + ".tmp-" + Guid.NewGuid().ToString("N");
            File.WriteAllText(temp, Pretty(json), new UTF8Encoding(false));
            if (File.Exists(Paths.ConfigPath)) File.Replace(temp, Paths.ConfigPath, null);
            else File.Move(temp, Paths.ConfigPath);
            Log.Write("config saved");
        }
        static string Pretty(string json)
        {
            // Keep readable formatting for users who edit config.json manually.
            StringBuilder sb = new StringBuilder(); int depth = 0; bool inStr = false; bool esc = false;
            foreach (char c in json)
            {
                if (inStr)
                {
                    sb.Append(c);
                    if (esc) esc = false; else if (c == '\\') esc = true; else if (c == '"') inStr = false;
                    continue;
                }
                if (c == '"') { inStr = true; sb.Append(c); continue; }
                if (c == '{' || c == '[') { sb.Append(c); sb.Append("\r\n"); depth++; sb.Append(new string(' ', depth * 2)); }
                else if (c == '}' || c == ']') { depth = Math.Max(0, depth - 1); sb.Append("\r\n"); sb.Append(new string(' ', depth * 2)); sb.Append(c); }
                else if (c == ',') { sb.Append(c); sb.Append("\r\n"); sb.Append(new string(' ', depth * 2)); }
                else if (c == ':') { sb.Append(": "); }
                else sb.Append(c);
            }
            return sb.ToString() + "\r\n";
        }
    }

    class ConfigValues
    {
        public string Token, DshCommand, Profile, Provider, Model, Effort, Workspace;
        public int Port;
        public bool Custom, Voice;
    }

    class SetupForm : Form
    {
        TextBox txtToken, txtDsh, txtProfile, txtProvider, txtModel, txtWorkspace;
        NumericUpDown numPort;
        ComboBox cmbMode, cmbEffort;
        Label lblCustomHint;
        public ConfigValues Values;

        public SetupForm(Dictionary<string, object> existing)
        {
            Text = "MOSS 驾驶舱 · 首次配置";
            Width = 690; Height = 560; StartPosition = FormStartPosition.CenterScreen; FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; MinimizeBox = false;
            Font = new Font("Microsoft YaHei UI", 9.5f);
            BackColor = Color.FromArgb(15, 20, 17); ForeColor = Color.FromArgb(235, 242, 235);
            int y = 18;
            AddLabel("配置电脑端与手机端的连接。手机设置页填写相同 Token 和本机局域网地址。", 20, y, 630, 38, Color.FromArgb(160, 176, 162)); y += 44;
            txtToken = AddField("访问 Token（手机端电脑 MCP 须填同一个）", ref y, ConfigStore.Token(existing) == "" ? ConfigStore.RandomToken() : ConfigStore.Token(existing));
            Button gen = new Button(); gen.Text = "重新生成"; gen.SetBounds(592, y - 31, 74, 25); gen.FlatStyle = FlatStyle.Flat; gen.BackColor = Color.FromArgb(35, 45, 38); gen.ForeColor = Color.FromArgb(200, 235, 150); Controls.Add(gen);
            gen.Click += delegate { txtToken.Text = ConfigStore.RandomToken(); };
            numPort = new NumericUpDown(); numPort.Minimum = 1024; numPort.Maximum = 65535; numPort.Value = ConfigStore.Port(existing); numPort.SetBounds(20, y, 140, 28); numPort.BackColor = Color.FromArgb(24, 32, 27); numPort.ForeColor = ForeColor; Controls.Add(numPort);
            AddLabel("端口", 174, y + 3, 120, 24, Color.FromArgb(165, 180, 168));
            txtDsh = AddField("DSH 启动命令（留空仅使用桌面直连）", ref y, DshValue(existing, "command", DefaultDsh()));
            Button browse = new Button(); browse.Text = "浏览…"; browse.SetBounds(592, y - 31, 74, 25); browse.FlatStyle = FlatStyle.Flat; browse.BackColor = Color.FromArgb(35, 45, 38); browse.ForeColor = ForeColor; Controls.Add(browse);
            browse.Click += delegate { OpenFileDialog d = new OpenFileDialog(); d.Filter = "DSH 启动器 (*.cmd;*.exe)|*.cmd;*.exe|所有文件|*.*"; if (d.ShowDialog() == DialogResult.OK) txtDsh.Text = d.FileName; };
            txtProfile = AddField("DSH profile（推荐 moss-dsh-sdk）", ref y, DshValue(existing, "profile", "moss-dsh-sdk"));
            AddLabel("模型策略", 20, y + 3, 100, 24, Color.FromArgb(165, 180, 168));
            cmbMode = new ComboBox(); cmbMode.DropDownStyle = ComboBoxStyle.DropDownList; cmbMode.Items.Add("跟随当前 DSH 桌面会话模型（推荐，不默认消耗 M4）"); cmbMode.Items.Add("单独配置 Provider / 模型 ID / 推理强度"); cmbMode.Items.Add("语音快速模型（独立预热）"); cmbMode.SetBounds(124, y, 420, 28); cmbMode.BackColor = Color.FromArgb(24, 32, 27); cmbMode.ForeColor = ForeColor; Controls.Add(cmbMode);
            bool existingCustom = string.Equals(DshValue(existing, "modelMode", "follow"), "custom", StringComparison.OrdinalIgnoreCase);
            cmbMode.SelectedIndex = DshValue(existing, "modelMode", "follow") == "voice" ? 2 : existingCustom ? 1 : 0; y += 38;
            txtProvider = AddField("SDK 网关 Provider（默认 magpie）", ref y, DshValue(existing, "provider", "magpie"));
            txtModel = AddField("模型 ID（单独配置时使用）", ref y, DshValue(existing, "model", "wb2api/cn:deepseek-v4.1-flash"));
            AddLabel("推理强度", 20, y + 3, 100, 24, Color.FromArgb(165, 180, 168));
            cmbEffort = new ComboBox(); cmbEffort.DropDownStyle = ComboBoxStyle.DropDownList; cmbEffort.Items.AddRange(new object[] { "off", "minimal", "low", "medium", "high", "xhigh", "max" }); cmbEffort.SetBounds(124, y, 140, 28); cmbEffort.BackColor = Color.FromArgb(24, 32, 27); cmbEffort.ForeColor = ForeColor; Controls.Add(cmbEffort);
            string eff = DshValue(existing, "reasoningEffort", "high"); int ei = cmbEffort.Items.IndexOf(eff); cmbEffort.SelectedIndex = ei >= 0 ? ei : 4; y += 36;
            string ws = existing == null ? "" : Convert.ToString(ConfigStore.Get(existing, "workspace"));
            if (string.IsNullOrEmpty(ws)) ws = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "MossWorkspace");
            txtWorkspace = AddField("工作区目录（DSH 文件读写/任务上下文）", ref y, ws);
            Button wsBrowse = new Button(); wsBrowse.Text = "选择…"; wsBrowse.SetBounds(592, y - 31, 74, 25); wsBrowse.FlatStyle = FlatStyle.Flat; wsBrowse.BackColor = Color.FromArgb(35, 45, 38); wsBrowse.ForeColor = ForeColor; Controls.Add(wsBrowse);
            wsBrowse.Click += delegate { FolderBrowserDialog fb = new FolderBrowserDialog(); fb.SelectedPath = txtWorkspace.Text; if (fb.ShowDialog() == DialogResult.OK) txtWorkspace.Text = fb.SelectedPath; };
            lblCustomHint = AddLabel("提示：需提前安装并登录 DSH 桌面端；本应用不内置 MOSS API Key。模型跟随需 DSH 桌面会话已打开。", 20, y, 630, 38, Color.FromArgb(150, 165, 152)); y += 40;
            Button ok = new Button(); ok.Text = "保存并启动驾驶舱"; ok.SetBounds(456, 470, 196, 38); ok.FlatStyle = FlatStyle.Flat; ok.BackColor = Color.FromArgb(200, 238, 120); ok.ForeColor = Color.FromArgb(22, 32, 16); ok.Font = new Font("Microsoft YaHei UI", 10f, FontStyle.Bold); Controls.Add(ok); ok.Click += OnSave;
            Button cancel = new Button(); cancel.Text = "取消"; cancel.SetBounds(350, 470, 94, 38); cancel.FlatStyle = FlatStyle.Flat; cancel.BackColor = Color.FromArgb(34, 43, 37); cancel.ForeColor = ForeColor; Controls.Add(cancel); cancel.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };
            AcceptButton = ok; CancelButton = cancel;
            txtToken.MaxLength = 128; txtToken.UseSystemPasswordChar = false;
            UpdateCustomEnabled(existing);
            cmbMode.SelectedIndexChanged += delegate { UpdateCustomEnabled(existing); };
        }
        string DefaultDsh()
        {
            string[] tries = new string[] { @"D:\DSH客户端\resources\runtime\cli\bin\dsh.cmd", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "DSH\\resources\\runtime\\cli\\bin\\dsh.cmd") };
            foreach (string p in tries) { if (File.Exists(p)) return p; }
            return "dsh.cmd";
        }
        static string DshValue(Dictionary<string, object> cfg, string key, string def)
        {
            if (cfg == null) return def;
            Dictionary<string, object> d = ConfigStore.Dsh(cfg);
            object v;
            if (key == "command" && d.TryGetValue("enabled", out v) && Equals(v, false)) return "";
            if (d.TryGetValue(key, out v) && v != null && Convert.ToString(v) != "") return Convert.ToString(v);
            return def;
        }
        Label AddLabel(string text, int x, int y, int w, int h, Color color)
        {
            Label l = new Label(); l.Text = text; l.SetBounds(x, y, w, h); l.ForeColor = color; l.BackColor = Color.Transparent; Controls.Add(l); return l;
        }
        TextBox AddField(string label, ref int y, string value)
        {
            AddLabel(label, 20, y, 560, 22, Color.FromArgb(178, 194, 180)); y += 25;
            TextBox tb = new TextBox(); tb.Text = value ?? ""; tb.SetBounds(20, y, 562, 28); tb.BackColor = Color.FromArgb(24, 32, 27); tb.ForeColor = Color.FromArgb(235, 242, 235); tb.BorderStyle = BorderStyle.FixedSingle; Controls.Add(tb); y += 42; return tb;
        }
        void UpdateCustomEnabled(Dictionary<string, object> existing)
        {
            bool voice = cmbMode.SelectedIndex == 2;
            bool custom = cmbMode.SelectedIndex > 0;
            txtProvider.Text = DshValue(existing, voice ? "voiceProvider" : "provider", "magpie");
            txtModel.Text = DshValue(existing, voice ? "voiceModel" : "model", "wb2api/cn:deepseek-v4.1-flash");
            cmbEffort.SelectedItem = DshValue(existing, voice ? "voiceEffort" : "reasoningEffort", voice ? "low" : "high");
            txtProvider.Enabled = custom; txtModel.Enabled = custom; cmbEffort.Enabled = custom;
            lblCustomHint.Text = custom ? "单独配置模式：SDK 网关会使用上面填写的 Provider / 模型 ID / 推理强度；应用后下一次任务生效。" : "跟随模式：自动读取当前 DSH 桌面会话的模型与推理强度；下面三项仅作为回退/单独配置使用。";
        }
        void OnSave(object sender, EventArgs e)
        {
            string token = txtToken.Text.Trim(); int port = (int)numPort.Value; string dsh = txtDsh.Text.Trim();
            if (token.Length < 8) { MessageBox.Show(this, "Token 至少 8 个字符（手机设置页需要填写同一个值）。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning); return; }

            string prof = txtProfile.Text.Trim(); if (prof.Length == 0) prof = "moss-dsh-sdk";
            string ws = txtWorkspace.Text.Trim(); if (ws.Length == 0) ws = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "MossWorkspace");
            try { Directory.CreateDirectory(ws); } catch { }
            Values = new ConfigValues { Token = token, Port = port, DshCommand = dsh, Profile = prof, Custom = cmbMode.SelectedIndex == 1, Voice = cmbMode.SelectedIndex == 2, Provider = txtProvider.Text.Trim() == "" ? "magpie" : txtProvider.Text.Trim(), Model = txtModel.Text.Trim(), Effort = Convert.ToString(cmbEffort.SelectedItem), Workspace = ws };
            if ((Values.Custom || Values.Voice) && Values.Model.Length == 0) { MessageBox.Show(this, "单独配置模式需要填写模型 ID。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning); return; }
            try { ConfigStore.SaveFromForm(Values); DialogResult = DialogResult.OK; Close(); }
            catch (Exception ex) { MessageBox.Show(this, "保存配置失败：" + ex.Message, Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error); }
        }
    }

    static class Browser
    {
        public static string CockpitUrl(int port, string token)
        {
            return "http://127.0.0.1:" + port + "/cockpit?token=" + Uri.EscapeDataString(token ?? "");
        }
        public static void Open(int port, string token)
        {
            string url = CockpitUrl(port, token);
            string[] browsers = new string[] {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
            };
            foreach (string exe in browsers)
            {
                if (!File.Exists(exe)) continue;
                try
                {
                    string profile = Paths.EdgeProfile;
                    Directory.CreateDirectory(profile);
                    ProcessStartInfo psi = new ProcessStartInfo(exe, "--app=\"" + url + "\" --window-size=1440,980 --user-data-dir=\"" + profile + "\" --no-first-run --no-default-browser-check");
                    psi.UseShellExecute = false; psi.CreateNoWindow = true;
                    Process.Start(psi);
                    Log.Write("cockpit opened via " + exe);
                    return;
                }
                catch (Exception ex) { Log.Write("browser app fail: " + ex.Message); }
            }
            try { Process.Start(url); } catch (Exception ex) { Log.Write("default browser fail: " + ex.Message); }
        }
    }

    class AppContext : ApplicationContext
    {
        Dictionary<string, object> cfg;
        Process agent;
        NotifyIcon tray;
        bool exiting = false;
        Icon appIcon;

        public AppContext()
        {
            Log.Write("launcher starting");
            try { appIcon = File.Exists(Paths.IconFile) ? new Icon(Paths.IconFile) : SystemIcons.Application; } catch { appIcon = SystemIcons.Application; }
            cfg = ConfigStore.Load();
            if (!ConfigStore.IsComplete(cfg))
            {
                if (!RunSetup()) { ExitThread(); return; }
                cfg = ConfigStore.Load();
            }
            BuildTray();
            StartAgentAndOpen();
        }

        bool RunSetup()
        {
            using (SetupForm f = new SetupForm(cfg))
            {
                return f.ShowDialog() == DialogResult.OK;
            }
        }

        void BuildTray()
        {
            tray = new NotifyIcon();
            tray.Icon = appIcon; tray.Text = Program.AppTitle; tray.Visible = true;
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add("打开驾驶舱", null, delegate { Browser.Open(ConfigStore.Port(cfg), ConfigStore.Token(cfg)); });
            menu.Items.Add("重新配置 Token / 模型", null, delegate { Reconfigure(); });
            menu.Items.Add("打开日志目录", null, delegate { try { Directory.CreateDirectory(Paths.LogDir); Process.Start("explorer.exe", Paths.LogDir); } catch { } });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出 MOSS 驾驶舱（停止电脑端）", null, delegate { ExitApp(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { Browser.Open(ConfigStore.Port(cfg), ConfigStore.Token(cfg)); };
        }

        void Reconfigure()
        {
            if (!RunSetup()) return;
            cfg = ConfigStore.Load();
            if (agent != null && !agent.HasExited) { KillTree(agent.Id); try { agent.WaitForExit(3000); } catch { } agent = null; }
            Thread.Sleep(500);
            StartAgentAndOpen();
        }

        bool Health(int port)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/health");
                req.Timeout = 800; req.ReadWriteTimeout = 800; req.Method = "GET";
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) { string s = sr.ReadToEnd(); return s.Contains("\"ok\":true"); }
            }
            catch { return false; }
        }

        void StartAgentAndOpen()
        {
            int port = ConfigStore.Port(cfg); string token = ConfigStore.Token(cfg);
            if (!Health(port))
            {
                if (!File.Exists(Paths.NodeExe)) { MessageBox.Show("缺少 runtime\\node.exe，请重新安装 MOSS 驾驶舱。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error); return; }
                if (!File.Exists(Paths.AgentScript)) { MessageBox.Show("缺少 app\\desktop\\moss-pc-agent.mjs，请重新安装 MOSS 驾驶舱。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error); return; }
                try
                {
                    Directory.CreateDirectory(Paths.LogDir);
                    ProcessStartInfo psi = new ProcessStartInfo(Paths.NodeExe, "\"" + Paths.AgentScript + "\"");
                    psi.WorkingDirectory = Paths.AgentDir; psi.UseShellExecute = false; psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true; psi.RedirectStandardError = true;
                    psi.EnvironmentVariables["MOSS_PC_CONFIG"] = Paths.ConfigPath;
                    agent = new Process(); agent.StartInfo = psi;
                    agent.OutputDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) SafeAppend(Paths.AgentLog, e.Data + "\r\n"); };
                    agent.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e) { if (e.Data != null) SafeAppend(Paths.AgentLog, "[stderr] " + e.Data + "\r\n"); };
                    agent.Start(); agent.BeginOutputReadLine(); agent.BeginErrorReadLine();
                    Log.Write("agent started pid=" + agent.Id);
                }
                catch (Exception ex) { MessageBox.Show("启动电脑端 Agent 失败：" + ex.Message, Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error); return; }
                bool ok = false;
                for (int i = 0; i < 30; i++) { Thread.Sleep(300); if (Health(port)) { ok = true; break; } }
                if (!ok)
                {
                    Log.Write("agent health check failed");
                    MessageBox.Show("电脑端 Agent 没有在端口 " + port + " 启动。请查看日志：" + Paths.AgentLog + "\n\n常见原因：端口被占用、DSH 未安装、配置中的工作区/Token 有误。", Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
            }
            else { Log.Write("existing agent already listening on port " + port); }
            Browser.Open(port, token);
        }

        static readonly object logLock = new object();
        static void SafeAppend(string path, string text)
        {
            try { lock (logLock) { File.AppendAllText(path, text, Encoding.UTF8); } } catch { }
        }

        static void KillTree(int pid)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("taskkill.exe", "/PID " + pid + " /T /F");
                psi.UseShellExecute = false; psi.CreateNoWindow = true; Process.Start(psi).WaitForExit(4000);
            }
            catch { }
        }

        void ExitApp()
        {
            if (exiting) return; exiting = true;
            try { if (tray != null) { tray.Visible = false; tray.Dispose(); } } catch { }
            if (agent != null && !agent.HasExited) { KillTree(agent.Id); }
            ExitThread();
        }
    }
}
