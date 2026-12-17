param(
  [string]$Action = 'snapshot',
  [string]$Name = '',
  [string]$AutomationId = '',
  [int]$Index = -1,
  [int]$Max = 80,
  [string]$WindowTitle = '',
  [string]$Text = '',
  [string]$Keys = '',
  [string]$Target = '',
  [string]$AppArgs = '',
  [string]$Path = '',
  [int]$X = 0,
  [int]$Y = 0,
  [int]$X2 = 0,
  [int]$Y2 = 0,
  [string]$Button = 'left',
  [int]$Count = 1,
  [int]$Delta = 0,
  [int]$DurationMs = 250,
  [int]$ImageMax = 1280
)

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'

function Out-Json($obj) {
  $obj | ConvertTo-Json -Depth 6 -Compress
}

try {
  Add-Type -AssemblyName UIAutomationClient
  Add-Type -AssemblyName UIAutomationTypes
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Drawing

  if (-not ('MossWin32' -as [type])) {
    Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class MossWin32 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  public static IntPtr FindVisibleWindowByTitle(string titleLike) {
    IntPtr found = IntPtr.Zero;
    string needle = (titleLike ?? string.Empty).ToLowerInvariant();
    if (needle.Length == 0) return found;
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      var sb = new StringBuilder(512);
      GetWindowText(h, sb, sb.Capacity);
      string t = sb.ToString();
      if (t.Length > 0 && t.ToLowerInvariant().Contains(needle)) { found = h; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
  }
  try { [void][MossWin32]::SetProcessDPIAware() } catch { }

  function Get-ForegroundWindowInfo {
    $h = [MossWin32]::GetForegroundWindow()
    $sb = New-Object System.Text.StringBuilder 512
    [void][MossWin32]::GetWindowText($h, $sb, $sb.Capacity)
    return [pscustomobject]@{ Handle = $h; Title = $sb.ToString() }
  }

  function Get-TargetWindow([string]$titleLike) {
    $root = [System.Windows.Automation.AutomationElement]::RootElement
    if ([string]::IsNullOrWhiteSpace($titleLike)) {
      $fg = Get-ForegroundWindowInfo
      $el = [System.Windows.Automation.AutomationElement]::FromHandle($fg.Handle)
      if ($el -ne $null) { return $el }
      $titleLike = $fg.Title
    } else {
      $fgHere = Get-ForegroundWindowInfo
      if ($fgHere.Title -and $fgHere.Title.ToLowerInvariant().Contains($titleLike.ToLowerInvariant())) {
        try {
          $fgEl = [System.Windows.Automation.AutomationElement]::FromHandle($fgHere.Handle)
          if ($fgEl -ne $null) { return $fgEl }
        } catch { }
      }
    }
    # Win32 顶层窗口枚举能覆盖 UWP/打包应用（例如新版记事本），UIA RootElement 的子窗口列表不一定包含它们。
    $hwnd = [MossWin32]::FindVisibleWindowByTitle($titleLike)
    if ($hwnd -ne [IntPtr]::Zero) {
      try {
        $byHandle = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
        if ($byHandle -ne $null) { return $byHandle }
      } catch { }
    }
    $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Window)
    $wins = $root.FindAll([System.Windows.Automation.TreeScope]::Children, $cond)
    foreach ($w in $wins) {
      try {
        $n = $w.Current.Name
        if ($n -and $n.ToLowerInvariant().Contains($titleLike.ToLowerInvariant())) { return $w }
      } catch { }
    }
    return $null
  }

  function Get-StartAppEntries {
    $out = @()
    try {
      $apps = Get-StartApps -ErrorAction Stop
      foreach ($a in $apps) {
        try {
          if ($a.Name -and $a.AppID) {
            $out += [pscustomobject]@{ name = [string]$a.Name; appid = [string]$a.AppID }
          }
        } catch { }
      }
    } catch { }
    return $out
  }

  function Resolve-StartApp([string]$query) {
    $q = ($query -replace '\s+', ' ').Trim().ToLowerInvariant()
    if (-not $q) { return $null }
    $apps = Get-StartAppEntries
    foreach ($a in $apps) {
      if ($a.name.ToLowerInvariant() -eq $q -or $a.appid.ToLowerInvariant() -eq $q) { return $a }
    }
    $cands = @()
    foreach ($a in $apps) {
      $n = $a.name.ToLowerInvariant()
      if ($a.name -match '卸载|Uninstall') { continue }
      if ($n.Contains($q) -or $a.appid.ToLowerInvariant().Contains($q)) { $cands += $a }
    }
    $cands = $cands | Sort-Object { $_.name.Length }
    return ($cands | Select-Object -First 1)
  }

  function Get-ShortType($el) {
    try {
      $t = $el.Current.ControlType.ProgrammaticName
      return ($t -replace '^ControlType\.', '')
    } catch { return 'Unknown' }
  }

  function Get-Snapshot($root, [int]$max) {
    $items = @()
    $desc = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    $limit = [Math]::Max(1, [Math]::Min($max, 120))
    foreach ($el in $desc) {
      try {
        $n = $el.Current.Name
        $aid = $el.Current.AutomationId
        if ([string]::IsNullOrWhiteSpace($n) -and [string]::IsNullOrWhiteSpace($aid)) { continue }
        $r = $el.Current.BoundingRectangle
        if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { continue }
        $val = ''
        $checked = $null
        try {
          if (-not $el.Current.IsPassword) {
            $vp = $null
            if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp) -and $vp -ne $null) {
              $val = [string]$vp.Current.Value
              if ($val.Length -gt 2000) { $val = $val.Substring(0, 2000) }
            }
          }
        } catch { $val = '' }
        try {
          $toggle = $null
          if ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$toggle) -and $toggle -ne $null) {
            $checked = ($toggle.Current.ToggleState -eq [System.Windows.Automation.ToggleState]::On)
          }
        } catch { $checked = $null }
        $items += [pscustomobject]@{
          index = $items.Count
          type = Get-ShortType $el
          name = [string]$n
          id = [string]$aid
          value = $val
          checked = $checked
          x = [int]$r.X
          y = [int]$r.Y
          w = [int]$r.Width
          h = [int]$r.Height
          enabled = [bool]$el.Current.IsEnabled
        }
      } catch { }
      if ($items.Count -ge $limit) { break }
    }
    return $items
  }

  switch ($Action.ToLowerInvariant()) {
    'screeninfo' {
      $b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      Out-Json ([pscustomobject]@{ ok = $true; x = [int]$b.X; y = [int]$b.Y; width = [int]$b.Width; height = [int]$b.Height })
    }
    'listwindows' {
      $list = @()
      $procs = Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Length -gt 0 } | Sort-Object ProcessName
      foreach ($p in $procs) {
        $list += [pscustomobject]@{ pid = $p.Id; process = $p.ProcessName; title = $p.MainWindowTitle }
      }
      Out-Json ([pscustomobject]@{ ok = $true; windows = $list })
    }
    'focuswindow' {
      $win = Get-TargetWindow $WindowTitle
      if ($win -eq $null) { Out-Json ([pscustomobject]@{ ok = $false; error = 'NO_WINDOW' }); exit 0 }
      $h = [IntPtr]$win.Current.NativeWindowHandle
      if ($h -eq [IntPtr]::Zero) { Out-Json ([pscustomobject]@{ ok = $false; error = 'NO_WINDOW_HANDLE' }); exit 0 }
      try { if ([MossWin32]::IsIconic($h)) { [void][MossWin32]::ShowWindow($h, 9) } } catch { }
      try { [void][MossWin32]::ShowWindow($h, 5) } catch { }
      [void][MossWin32]::SetForegroundWindow($h)
      $watch = [Diagnostics.Stopwatch]::StartNew()
      while ([MossWin32]::GetForegroundWindow() -ne $h -and $watch.ElapsedMilliseconds -lt 600) {
        Start-Sleep -Milliseconds 15
      }
      $ok = [MossWin32]::GetForegroundWindow() -eq $h
      Out-Json ([pscustomobject]@{ ok = [bool]$ok; title = [string]$win.Current.Name })
    }
    'snapshot' {
      $win = Get-TargetWindow $WindowTitle
      if ($win -eq $null) { Out-Json ([pscustomobject]@{ ok = $false; error = 'NO_WINDOW' }); exit 0 }
      $fg = Get-ForegroundWindowInfo
      $elems = Get-Snapshot $win $Max
      $wr = $win.Current.BoundingRectangle
      Out-Json ([pscustomobject]@{
        ok = $true
        foreground = $fg.Title
        window = [string]$win.Current.Name
        window_x = [int]$wr.X
        window_y = [int]$wr.Y
        window_width = [int]$wr.Width
        window_height = [int]$wr.Height
        elements = $elems
      })
    }
    'click' {
      $win = Get-TargetWindow $WindowTitle
      if ($win -eq $null) { Out-Json ([pscustomobject]@{ ok = $false; error = 'NO_WINDOW' }); exit 0 }
      $desc = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
      $matches = @()
      foreach ($el in $desc) {
        try {
          $n = [string]$el.Current.Name
          $aid = [string]$el.Current.AutomationId
          $hitName = (-not [string]::IsNullOrWhiteSpace($Name)) -and $n.Equals($Name, [System.StringComparison]::OrdinalIgnoreCase)
          $hitContains = (-not [string]::IsNullOrWhiteSpace($Name)) -and $n.IndexOf($Name, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
          $hitId = (-not [string]::IsNullOrWhiteSpace($AutomationId)) -and $aid.Equals($AutomationId, [System.StringComparison]::OrdinalIgnoreCase)
          if ($hitName -or $hitId) { $matches += $el }
          elseif ($hitContains) { $matches += $el }
        } catch { }
        if ($matches.Count -ge 200) { break }
      }
      if ($matches.Count -eq 0) { Out-Json ([pscustomobject]@{ ok = $false; error = 'CONTROL_NOT_FOUND' }); exit 0 }
      $pickIndex = $Index
      if ($pickIndex -lt 0 -or $pickIndex -ge $matches.Count) { $pickIndex = 0 }
      $target = $matches[$pickIndex]
      $shown = [string]$target.Current.Name
      $kind = Get-ShortType $target
      $pattern = $null
      try {
        if ($target.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
          $pattern.Invoke()
          Out-Json ([pscustomobject]@{ ok = $true; method = 'invoke'; type = $kind; name = $shown }); exit 0
        }
      } catch { }
      try {
        $pattern = $null
        if ($target.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
          $pattern.Select()
          Out-Json ([pscustomobject]@{ ok = $true; method = 'select'; type = $kind; name = $shown }); exit 0
        }
      } catch { }
      try {
        $pattern = $null
        if ($target.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
          $pattern.Toggle()
          Out-Json ([pscustomobject]@{ ok = $true; method = 'toggle'; type = $kind; name = $shown }); exit 0
        }
      } catch { }
      $r = $target.Current.BoundingRectangle
      $cx = [int]($r.X + $r.Width / 2)
      $cy = [int]($r.Y + $r.Height / 2)
      [void][MossWin32]::SetCursorPos($cx, $cy)
      [MossWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
      [MossWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      Out-Json ([pscustomobject]@{ ok = $true; method = 'mouse'; type = $kind; name = $shown; x = $cx; y = $cy })
    }
    'type' {
      if ([string]::IsNullOrEmpty($Text)) { Out-Json ([pscustomobject]@{ ok = $false; error = 'EMPTY_TEXT' }); exit 0 }
      $setOk = $false
      for ($attempt = 0; $attempt -lt 5 -and -not $setOk; $attempt++) {
        try {
          [System.Windows.Forms.Clipboard]::SetDataObject($Text, $true, 10, 100)
          $setOk = $true
        } catch {
          Start-Sleep -Milliseconds 120
        }
      }
      if (-not $setOk) { Out-Json ([pscustomobject]@{ ok = $false; error = 'CLIPBOARD_BUSY' }); exit 0 }
      Start-Sleep -Milliseconds 80
      [System.Windows.Forms.SendKeys]::SendWait('^v')
      Out-Json ([pscustomobject]@{ ok = $true; typed = $Text.Length })
    }
    'key' {
      if ([string]::IsNullOrWhiteSpace($Keys)) { Out-Json ([pscustomobject]@{ ok = $false; error = 'EMPTY_KEYS' }); exit 0 }
      [System.Windows.Forms.SendKeys]::SendWait($Keys)
      Out-Json ([pscustomobject]@{ ok = $true; keys = $Keys })
    }
    'listapps' {
      $q = ''
      if (-not [string]::IsNullOrWhiteSpace($Name)) { $q = $Name.Trim().ToLowerInvariant() }
      if (-not [string]::IsNullOrWhiteSpace($Text)) { $q = $Text.Trim().ToLowerInvariant() }
      $items = @()
      foreach ($a in (Get-StartAppEntries)) {
        if ($a.name -match '卸载|Uninstall') { continue }
        if (-not $q -or $a.name.ToLowerInvariant().Contains($q) -or $a.appid.ToLowerInvariant().Contains($q)) { $items += $a }
        if ($items.Count -ge [Math]::Max(40, $Max)) { break }
      }
      Out-Json ([pscustomobject]@{ ok = $true; count = $items.Count; apps = $items })
    }
    'openapp' {
      if ([string]::IsNullOrWhiteSpace($Target)) { Out-Json ([pscustomobject]@{ ok = $false; error = 'EMPTY_TARGET' }); break }
      $target = $Target.Trim()
      $appArgs = [string]$AppArgs
      $started = $false
      $method = ''
      $appName = ''
      $appId = ''
      try {
        if (Test-Path -LiteralPath $target) {
          if ([string]::IsNullOrWhiteSpace($appArgs)) { Start-Process -FilePath $target }
          else { Start-Process -FilePath $target -ArgumentList $appArgs }
          $started = $true; $method = 'path'; $appName = $target
        } elseif ($target -match '^[a-zA-Z][a-zA-Z0-9+.-]*://') {
          Start-Process -FilePath $target
          $started = $true; $method = 'url'; $appName = $target
        } elseif ($target -match '\.(exe|bat|cmd|com|msc|lnk)$' -or [System.IO.Path]::IsPathRooted($target)) {
          if ([string]::IsNullOrWhiteSpace($appArgs)) { Start-Process -FilePath $target }
          else { Start-Process -FilePath $target -ArgumentList $appArgs }
          $started = $true; $method = 'executable'; $appName = $target
        } else {
          $match = Resolve-StartApp $target
          if ($match -ne $null) {
            Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\' + $match.appid)
            $started = $true; $method = 'startapp'; $appName = $match.name; $appId = $match.appid
          } else {
            $cmd = Get-Command $target -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($cmd -ne $null) {
              if ([string]::IsNullOrWhiteSpace($appArgs)) { Start-Process -FilePath $cmd.Source }
              else { Start-Process -FilePath $cmd.Source -ArgumentList $appArgs }
              $started = $true; $method = 'command'; $appName = $target
            } else {
              $roots = @("$env:APPDATA\Microsoft\Windows\Start Menu\Programs", "$env:ProgramData\Microsoft\Windows\Start Menu\Programs")
              $lnk = $null
              foreach ($root in $roots) {
                if (Test-Path -LiteralPath $root) {
                  $lnk = Get-ChildItem -Path $root -Recurse -Filter '*.lnk' -ErrorAction SilentlyContinue | Where-Object { $_.Name -notmatch '卸载|Uninstall' -and $_.BaseName.ToLowerInvariant().Contains($target.ToLowerInvariant()) } | Sort-Object { $_.BaseName.Length } | Select-Object -First 1
                  if ($lnk -ne $null) { break }
                }
              }
              if ($lnk -ne $null) {
                if ([string]::IsNullOrWhiteSpace($appArgs)) { Start-Process -FilePath $lnk.FullName }
                else { Start-Process -FilePath $lnk.FullName -ArgumentList $appArgs }
                $started = $true; $method = 'shortcut'; $appName = $lnk.BaseName
              }
            }
          }
        }
      } catch {
        Out-Json ([pscustomobject]@{ ok = $false; error = [string]$_.Exception.Message; target = $target }); break
      }
      if ($started) {
        Out-Json ([pscustomobject]@{ ok = $true; started = $appName; target = $target; method = $method; appName = $appName; appId = $appId })
      } else {
        $suggestions = @()
        try {
          $all = Get-StartAppEntries
          $firstChar = if ($target.Length -gt 0) { $target.Substring(0, 1) } else { '' }
          $suggestions = @($all | Where-Object { $_.name -notmatch '卸载|Uninstall' } | Sort-Object name | Select-Object -First 12 | ForEach-Object { $_.name })
        } catch { }
        Out-Json ([pscustomobject]@{ ok = $false; error = 'APP_NOT_FOUND'; target = $target; suggestions = $suggestions })
      }
    }
    'screenshot' {
      $bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
      $bmp = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
      $g = [System.Drawing.Graphics]::FromImage($bmp)
      $g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
      $g.Dispose()
      $maxSide = 1280
      if ($ImageMax -gt 0) { $maxSide = [Math]::Max(320, [Math]::Min(3840, $ImageMax)) }
      $longSide = [Math]::Max($bounds.Width, $bounds.Height)
      if ($longSide -gt $maxSide) {
        $scale = $maxSide / $longSide
        $nw = [int][Math]::Max(1, [Math]::Round($bounds.Width * $scale))
        $nh = [int][Math]::Max(1, [Math]::Round($bounds.Height * $scale))
        $resized = New-Object System.Drawing.Bitmap $nw, $nh
        $g2 = [System.Drawing.Graphics]::FromImage($resized)
        $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g2.DrawImage($bmp, 0, 0, $nw, $nh)
        $g2.Dispose()
        $bmp.Dispose()
        $bmp = $resized
      }
      $ms = New-Object System.IO.MemoryStream
      $enc = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1
      $ep = New-Object System.Drawing.Imaging.EncoderParameters 1
      $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]70)
      if ($enc -ne $null) { $bmp.Save($ms, $enc, $ep) } else { $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Jpeg) }
      $b64 = [Convert]::ToBase64String($ms.ToArray())
      $iw = $bmp.Width
      $ih = $bmp.Height
      $bmp.Dispose()
      $ms.Dispose()
      if (-not [string]::IsNullOrWhiteSpace($Path)) {
        try { [System.IO.File]::WriteAllBytes($Path, [Convert]::FromBase64String($b64)) } catch { }
      }
      Out-Json ([pscustomobject]@{
        ok = $true
        mime = 'image/jpeg'
        image_base64 = $b64
        image_width = $iw
        image_height = $ih
        screen_x = [int]$bounds.X
        screen_y = [int]$bounds.Y
        screen_width = [int]$bounds.Width
        screen_height = [int]$bounds.Height
      })
    }
    'movexy' {
      [void][MossWin32]::SetCursorPos($X, $Y)
      Out-Json ([pscustomobject]@{ ok = $true; x = $X; y = $Y })
    }
    'clickxy' {
      [void][MossWin32]::SetCursorPos($X, $Y)
      Start-Sleep -Milliseconds 40
      $down = 0x0002
      $up = 0x0004
      $btn = $Button.ToLowerInvariant()
      if ($btn -eq 'right') { $down = 0x0008; $up = 0x0010 }
      elseif ($btn -eq 'middle') { $down = 0x0020; $up = 0x0040 }
      $times = [Math]::Max(1, [Math]::Min(3, $Count))
      for ($i = 0; $i -lt $times; $i++) {
        [MossWin32]::mouse_event($down, 0, 0, 0, [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 30
        [MossWin32]::mouse_event($up, 0, 0, 0, [UIntPtr]::Zero)
        if ($i -lt $times - 1) { Start-Sleep -Milliseconds 90 }
      }
      Out-Json ([pscustomobject]@{ ok = $true; x = $X; y = $Y; button = $btn; count = $times })
    }
    'dragxy' {
      [void][MossWin32]::SetCursorPos($X, $Y)
      Start-Sleep -Milliseconds 50
      [MossWin32]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 40
      $steps = [Math]::Max(8, [Math]::Min(60, [int]($DurationMs / 15)))
      $pause = [Math]::Max(5, [int]($DurationMs / $steps))
      for ($i = 1; $i -le $steps; $i++) {
        $px = [int]($X + ($X2 - $X) * $i / $steps)
        $py = [int]($Y + ($Y2 - $Y) * $i / $steps)
        [void][MossWin32]::SetCursorPos($px, $py)
        Start-Sleep -Milliseconds $pause
      }
      [MossWin32]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)
      Out-Json ([pscustomobject]@{ ok = $true; from = @($X, $Y); to = @($X2, $Y2) })
    }
    'scrollxy' {
      [void][MossWin32]::SetCursorPos($X, $Y)
      Start-Sleep -Milliseconds 30
      if ($Delta -eq 0) { $Delta = 1 }
      $sign = [Math]::Sign($Delta)
      $n = [Math]::Max(1, [Math]::Min(10, [Math]::Abs($Delta)))
      for ($i = 0; $i -lt $n; $i++) {
        [MossWin32]::mouse_event(0x0800, 0, 0, ($sign * 120), [UIntPtr]::Zero)
        Start-Sleep -Milliseconds 40
      }
      Out-Json ([pscustomobject]@{ ok = $true; x = $X; y = $Y; delta = $Delta })
    }
    default {
      Out-Json ([pscustomobject]@{ ok = $false; error = 'UNKNOWN_ACTION' })
    }
  }
} catch {
  Out-Json ([pscustomobject]@{ ok = $false; error = [string]$_.Exception.Message })
}
