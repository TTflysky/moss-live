using System;
using System.Diagnostics;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;
using System.Windows.Forms;
using System.Web.Script.Serialization;

// Private stdio worker. UIA notifications invalidate state without transmitting text.
class DesktopWorker : NativeWindow {
    [StructLayout(LayoutKind.Sequential)]
    struct Device { public ushort Page, Usage; public uint Flags; public IntPtr Target; }
    [DllImport("user32.dll")] static extern bool RegisterRawInputDevices(Device[] devices, uint count, int size);
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr handle, out uint pid);
    [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] static extern void mouse_event(int flags, int x, int y, int data, UIntPtr extra);
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

    delegate bool WindowCallback(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    static extern int GetApplicationUserModelId(IntPtr process, ref uint size, StringBuilder appId);
    [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);

    [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    static string ProcessName(uint pid) {
        var process = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (process == IntPtr.Zero) return "";
        try {
            int size = 1024;
            var image = new StringBuilder(size);
            return QueryFullProcessImageName(process, 0, image, ref size) ? System.IO.Path.GetFileNameWithoutExtension(image.ToString()) : "";
        } finally { CloseHandle(process); }
    }
    static object ListWindows() {
        var windows = new List<object>();
        var title = new StringBuilder(1024);
        EnumWindows((window, data) => {
            if (!IsWindowVisible(window) || GetWindowText(window, title, title.Capacity) == 0) return true;
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            windows.Add(new { pid, process = ProcessName(pid), title = title.ToString() });
            return true;
        }, IntPtr.Zero);
        return new { ok = true, windows };
    }

    static object AppIdentity(uint pid) {
        string name = "", product = "", description = "", appid = "";
        try {
            using (var process = Process.GetProcessById((int)pid)) {
                name = process.ProcessName;
                uint size = 256;
                var id = new StringBuilder((int)size);
                if (GetApplicationUserModelId(process.Handle, ref size, id) == 0) appid = id.ToString();
                var info = process.MainModule.FileVersionInfo;
                product = info.ProductName;
                description = info.FileDescription;
            }
        } catch (Exception) { /* Protected or transient process. */ }
        return new { name, product, description, appid };
    }

    class Request {
        public int id { get; set; }
        public string Action { get; set; }
        public string AppId { get; set; }
        public int X { get; set; }
        public int Y { get; set; }
        public string Button { get; set; }
        public int Count { get; set; }
        public int Delta { get; set; }
    }
    // A transparent, click-through indicator that never takes keyboard focus.
    sealed class Indicator : Form {
        readonly System.Windows.Forms.Timer hide = new System.Windows.Forms.Timer { Interval = 2500 };
        public Indicator() {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            TopMost = true;
            StartPosition = FormStartPosition.Manual;
            BackColor = TransparencyKey = Color.Magenta;
            ClientSize = new Size(64, 64);
            hide.Tick += (s, e) => { hide.Stop(); Hide(); };
        }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams {
            get {
                var p = base.CreateParams;
                p.ExStyle |= 0x08080020; // NOACTIVATE | LAYERED | TRANSPARENT
                return p;
            }
        }
        protected override void OnPaint(PaintEventArgs e) {
            using (var border = new Pen(Color.FromArgb(15, 28, 18), 8))
            using (var accent = new Pen(Color.FromArgb(204, 255, 79), 4)) {
                e.Graphics.DrawEllipse(border, 7, 7, 50, 50);
                e.Graphics.DrawEllipse(accent, 7, 7, 50, 50);
            }
        }
        public void Mark(int x, int y) {
            hide.Stop();
            Location = new Point(x - Width / 2, y - Height / 2);
            Show();
            hide.Start();
        }
    }
    static Indicator indicator;
    static readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static readonly object output = new object();
    static volatile bool takeover;
    static int dirty = 1;
    static IntPtr previous;
    static volatile bool observing;
    static volatile string focusType = "";
    static bool escDown;
    static long lastEscape;
    static void CheckEscape() {
        bool down = GetAsyncKeyState(0x1B) < 0;
        if (down && !escDown) {
            long now = Stopwatch.GetTimestamp();
            if (lastEscape != 0 && now - lastEscape <= Stopwatch.Frequency / 2) {
                Send(new { kind = "escape" });
                lastEscape = 0;
            } else lastEscape = now;
        }
        escDown = down;
    }
    static void Send(object msg) {
        lock (output) Console.WriteLine(json.Serialize(msg));
    }
    protected override void WndProc(ref Message msg) {
        // WM_INPUT only signals physical activity. No key or mouse data is read.
        if (msg.Msg == 0xff && takeover) {
            takeover = false;
            Send(new { kind = "takeover" });
        }
        base.WndProc(ref msg);
    }
    static void Publish(object sender, EventArgs args) {
        CheckEscape();
        IntPtr handle = GetForegroundWindow();
        if (Interlocked.Exchange(ref dirty, 0) == 0 && handle == previous) return;
        bool switched = handle != previous;
        previous = handle;
        uint pid;
        GetWindowThreadProcessId(handle, out pid);
        Send(new { kind = "change", pid, window = handle.ToInt64(), focusType });
        if (switched && observing && pid != 0) Send(new { kind = "application", window = handle.ToInt64(), app = AppIdentity(pid) });
    }
    static void Subscribe() {
        try {
            Automation.AddAutomationFocusChangedEventHandler((s, e) => {
                try { focusType = ((AutomationElement)s).Current.ControlType.ProgrammaticName; }
                catch (Exception) { focusType = ""; }
                Interlocked.Exchange(ref dirty, 1);
            });
            Automation.AddAutomationEventHandler(WindowPattern.WindowOpenedEvent, AutomationElement.RootElement,
                TreeScope.Subtree, (s, e) => Interlocked.Exchange(ref dirty, 1));
            Automation.AddAutomationPropertyChangedEventHandler(AutomationElement.RootElement, TreeScope.Subtree,
                (s, e) => Interlocked.Exchange(ref dirty, 1), TogglePattern.ToggleStateProperty, AutomationElement.IsEnabledProperty);
            Send(new { kind = "uia" });
        } catch (Exception) { Send(new { kind = "uiaUnavailable" }); }
    }
    static object Execute(Request req) {
        if (req.Action == "listwindows") return ListWindows();
        if (req.Action == "observe" || req.Action == "unobserve") {
            observing = req.Action == "observe";
            return new { ok = true, window = GetForegroundWindow().ToInt64() };
        }
        if (req.Action == "mark") {
            indicator.Invoke(new Action(() => indicator.Mark(req.X, req.Y)));
            return new { ok = true, x = req.X, y = req.Y };
        }
        if (req.Action == "screeninfo") {
            var b = Screen.PrimaryScreen.Bounds;
            return new { ok = true, x = b.X, y = b.Y, width = b.Width, height = b.Height };
        }
        if (req.Action == "arm" || req.Action == "disarm") {
            takeover = req.Action == "arm";
            return new { ok = true };
        }
        if (req.Action == "launch" && !String.IsNullOrEmpty(req.AppId) && !req.AppId.Contains("\"")) {
            Process.Start("explorer.exe", "\"shell:AppsFolder\\" + req.AppId + "\"");
            return new { ok = true, method = "startapp", appId = req.AppId };
        }
        if (req.Action != "clickxy" && req.Action != "movexy" && req.Action != "scrollxy") throw new ArgumentException();
        if (!SetCursorPos(req.X, req.Y)) throw new InvalidOperationException();
        if (req.Action == "scrollxy") {
            int steps = Math.Max(-10, Math.Min(10, req.Delta == 0 ? 1 : req.Delta));
            mouse_event(0x800, 0, 0, steps * 120, UIntPtr.Zero);
        } else if (req.Action == "clickxy") {
            int down = req.Button == "right" ? 8 : req.Button == "middle" ? 32 : 2;
            for (int i = 0; i < Math.Max(1, Math.Min(3, req.Count)); i++) {
                mouse_event(down, 0, 0, 0, UIntPtr.Zero);
                mouse_event(down * 2, 0, 0, 0, UIntPtr.Zero);
            }
        }
        return new { ok = true, x = req.X, y = req.Y, button = req.Button, count = req.Count, delta = req.Delta };
    }
    static void Read() {
        var parser = new JavaScriptSerializer();
        string line;
        while ((line = Console.ReadLine()) != null) {
            Request req = null;
            try {
                req = parser.Deserialize<Request>(line);
                Send(new { req.id, result = Execute(req) });
            } catch (Exception) {
                Send(new { id = req == null ? 0 : req.id, result = new { ok = false, error = "NATIVE_ACTION_FAILED" } });
            }
        }
        Environment.Exit(0);
    }
    [STAThread]
    static void Main() {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        SetProcessDPIAware();
        indicator = new Indicator();
        var indicatorHandle = indicator.Handle;
        var worker = new DesktopWorker();
        worker.CreateHandle(new CreateParams { Parent = new IntPtr(-3) });
        Device[] devices = {
            new Device { Page = 1, Usage = 2, Flags = 256, Target = worker.Handle },
            new Device { Page = 1, Usage = 6, Flags = 256, Target = worker.Handle }
        };
        bool input = RegisterRawInputDevices(devices, 2, Marshal.SizeOf(typeof(Device)));
        Send(new { kind = "ready", input });
        var timer = new System.Windows.Forms.Timer { Interval = 30 };
        timer.Tick += Publish;
        timer.Start();
        new Thread(Read) { IsBackground = true }.Start();
        new Thread(Subscribe) { IsBackground = true }.Start();
        Application.Run();
        GC.KeepAlive(worker);
    }
}
