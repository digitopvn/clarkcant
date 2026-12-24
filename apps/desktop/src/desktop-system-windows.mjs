/**
 * What Windows says about its windows and about Explorer's selection, asked through Windows PowerShell.
 *
 * Neither question has an answer in Electron. The scripts only read: they enumerate windows and monitors, and ask the
 * Shell which items are selected in the Explorer window the person was in. No clipboard is touched and no key is sent,
 * which is how a selection is often taken and why that also overwrites what the person had copied.
 *
 * Tested against hand-written output in the shape these scripts print. Not yet run on a Windows machine.
 */

/** Windows PowerShell 5.1, which ships with Windows; `pwsh` may be missing and has no COM apartment by default. */
export function powershellPath(env = process.env) {
  return `${env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

export const powershellArgs = (script) => ["-NoProfile", "-NonInteractive", "-Sta", "-Command", script];

/**
 * The window functions, compiled once per run. `~` stands for a double quote, so the script holds none and crosses the
 * command line unchanged. Coordinates are real screen pixels because the thread declares itself aware of each
 * monitor's scale; without that Windows would answer in pixels scaled to the first monitor.
 */
const NATIVE = `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -TypeDefinition ('
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class ClarkWindows {
  [StructLayout(LayoutKind.Sequential)] public struct Area { public int L, T, R, B; }
  public class Item { public long id; public int pid; public string title; public string kind; public int x, y, w, h; public bool min; }
  public class Screen { public int x, y, w, h; }
  delegate bool EachWindow(IntPtr h, IntPtr p);
  delegate bool EachScreen(IntPtr m, IntPtr d, ref Area r, IntPtr p);
  [DllImport(~user32.dll~)] static extern bool EnumWindows(EachWindow f, IntPtr p);
  [DllImport(~user32.dll~)] static extern bool EnumDisplayMonitors(IntPtr d, IntPtr c, EachScreen f, IntPtr p);
  [DllImport(~user32.dll~)] static extern bool IsWindowVisible(IntPtr h);
  [DllImport(~user32.dll~)] static extern bool IsIconic(IntPtr h);
  [DllImport(~user32.dll~)] static extern IntPtr GetForegroundWindow();
  [DllImport(~user32.dll~)] static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);
  [DllImport(~user32.dll~, CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport(~user32.dll~, CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport(~user32.dll~)] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport(~dwmapi.dll~, EntryPoint=~DwmGetWindowAttribute~)] static extern int FrameOf(IntPtr h, int a, out Area r, int n);
  [DllImport(~dwmapi.dll~, EntryPoint=~DwmGetWindowAttribute~)] static extern int FlagOf(IntPtr h, int a, out int v, int n);
  static void PerMonitor() { SetThreadDpiAwarenessContext(new IntPtr(-4)); }
  public static List<Item> Windows() {
    PerMonitor(); var found = new List<Item>();
    EnumWindows((h, p) => {
      int cloaked; Area r; uint pid;
      if (!IsWindowVisible(h) || (FlagOf(h, 14, out cloaked, 4) == 0 && cloaked != 0)) return true;
      if (FrameOf(h, 9, out r, 16) != 0 || r.R <= r.L || r.B <= r.T) return true;
      GetWindowThreadProcessId(h, out pid);
      var t = new StringBuilder(300); GetWindowText(h, t, 300); var k = new StringBuilder(100); GetClassName(h, k, 100);
      found.Add(new Item { id = h.ToInt64(), pid = (int)pid, title = t.ToString(), kind = k.ToString(), x = r.L, y = r.T, w = r.R - r.L, h = r.B - r.T, min = IsIconic(h) });
      return found.Count < 512;
    }, IntPtr.Zero);
    return found;
  }
  public static List<Screen> Screens() {
    PerMonitor(); var found = new List<Screen>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, (IntPtr m, IntPtr d, ref Area r, IntPtr p) => {
      found.Add(new Screen { x = r.L, y = r.T, w = r.R - r.L, h = r.B - r.T }); return true; }, IntPtr.Zero);
    return found;
  }
  public static long Front() { return GetForegroundWindow().ToInt64(); }
}').Replace('~',[string][char]34)
$names=@{}
function Name($p){ if(-not $names.ContainsKey($p)){ $n=''; try{$n=(Get-Process -Id $p).ProcessName}catch{}; $names[$p]=$n }; $names[$p] }
$windows=@([ClarkWindows]::Windows())
$front=[ClarkWindows]::Front()
`;

/** Every visible window front to back, the monitors, and the window in front. */
export const INVENTORY_SCRIPT = `${NATIVE}
$list=@($windows | ForEach-Object { @{id=[string]$_.id;pid=$_.pid;app=(Name $_.pid);title=$_.title;x=$_.x;y=$_.y;w=$_.w;h=$_.h;min=$_.min} })
$screens=@([ClarkWindows]::Screens() | ForEach-Object { @{x=$_.x;y=$_.y;w=$_.w;h=$_.h} })
ConvertTo-Json -Compress -Depth 4 @{front=[string]$front;windows=$list;monitors=$screens}
`;

/** Where the script finds which apps are kept out: PowerShell reads a variable of the environment as text, never as a command. */
export const KEPT_OUT_VARIABLE = "CLARK_KEPT_OUT";

/**
 * What is selected in the window the person was in: the one in front, or the one behind Clark when Clark already is.
 *
 * In Explorer, its selected items. Elsewhere, the selected text the focused control offers to assistive technology,
 * unless the control is a password. An Explorer window with several tabs is reported as such: the Shell lists every tab
 * under the same window and does not say which one is showing, so choosing one would be a guess. The icons on the desktop
 * itself are in none of those windows, which is reported as such too: it is not the same as nothing being selected.
 *
 * A zip file is a folder to the Shell as well as a file, so whether there is a file at the path decides.
 *
 * In an app that is kept out nothing is looked at beyond its name, compared the way `isSensitiveApp` does.
 */
export const selectionScript = (ownPid) => `${NATIVE}
$own=${Math.trunc(Number(ownPid))}
$at=$windows | Where-Object { $_.id -eq $front } | Select-Object -First 1
$behind=($at -and $at.pid -eq $own)
if($behind){ $at=$windows | Where-Object { $_.pid -ne $own -and -not $_.min -and $_.kind -ne 'Shell_TrayWnd' } | Select-Object -First 1 }
$answer=@{front=$null;kind='none';tabs=0;items=@();text='';secret=$false}
if($at){
  $answer.front=@{id=[string]$at.id;pid=$at.pid;app=(Name $at.pid);title=$at.title}
  $app=([string](Name $at.pid)).Normalize([Text.NormalizationForm]::FormC).ToLowerInvariant() -replace '[^\\p{L}\\p{N}]',''
  $keptOut=@(([string]$env:${KEPT_OUT_VARIABLE}).Split(' ') | Where-Object { $_ -and $app.StartsWith($_,[StringComparison]::Ordinal) })
  if($keptOut.Count -gt 0){
    $answer.secret=$true
  } elseif($at.kind -eq 'CabinetWClass'){
    $answer.kind='explorer'
    $tabs=@((New-Object -ComObject Shell.Application).Windows() | Where-Object { [int64]$_.HWND -eq $at.id })
    $answer.tabs=$tabs.Count
    if($tabs.Count -eq 1){
      $answer.items=@($tabs[0].Document.SelectedItems() | Select-Object -First 65 | ForEach-Object { @{path=[string]$_.Path;folder=([bool]$_.IsFolder -and -not [IO.File]::Exists([string]$_.Path));file=[bool]$_.IsFileSystem} })
    }
  } elseif($at.kind -eq 'Progman' -or $at.kind -eq 'WorkerW'){
    $answer.kind='desktop'
  } elseif(-not $behind){
    $answer.kind='text'
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $el=[System.Windows.Automation.AutomationElement]::FocusedElement
    if($el -and $el.Current.ProcessId -eq $at.pid){
      if($el.Current.IsPassword){ $answer.secret=$true } else {
        $pattern=$null
        if($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern,[ref]$pattern)){
          $answer.text=[string]::Join([string][char]10,@($pattern.GetSelection() | ForEach-Object { $_.GetText(65537) }))
        }
      }
    }
  }
}
ConvertTo-Json -Compress -Depth 4 $answer
`;

const text = (value, limit) => (typeof value === "string" ? value.slice(0, limit) : "");
const whole = (value) => typeof value === "number" && Number.isInteger(value);
const id = (value) => (typeof value === "string" && /^\d{1,20}$/.test(value) ? value : undefined);

/** The inventory script's answer, or nothing when it is not one. */
export function readWindowsInventory(stdout) {
  const answer = parse(stdout);
  if (!Array.isArray(answer?.windows) || !Array.isArray(answer.monitors) || answer.monitors.length === 0) return undefined;
  const area = (entry) =>
    [entry?.x, entry?.y, entry?.w, entry?.h].every(whole) && entry.w > 0 && entry.h > 0
      ? { x: entry.x, y: entry.y, width: entry.w, height: entry.h }
      : undefined;
  const monitors = answer.monitors.map(area);
  const windows = answer.windows.map((entry) => {
    const bounds = area(entry);
    const name = id(entry?.id);
    if (bounds === undefined || name === undefined || !whole(entry.pid)) return undefined;
    return { id: name, pid: entry.pid, app: text(entry.app, 200), title: text(entry.title, 300), bounds, frame: bounds, minimized: entry.min === true };
  });
  // One unreadable window could be the one in the way, so the whole answer is given up rather than that entry.
  if ([...monitors, ...windows].includes(undefined)) return undefined;
  return { plane: /** @type {const} */ ("px"), windows, monitors, front: id(answer.front) };
}

/** The selection script's answer, or nothing when it is not one. */
export function readWindowsSelection(stdout) {
  const answer = parse(stdout);
  if (typeof answer !== "object" || answer === null || !["none", "explorer", "desktop", "text"].includes(answer.kind)) return undefined;
  const front = answer.front;
  const source = typeof front === "object" && front !== null
    ? { app: text(front.app, 200), windowId: id(front.id), windowTitle: text(front.title, 300) }
    : undefined;
  if (answer.secret === true) return { source, secret: true };
  if (answer.kind === "desktop") return { source, unreadable: true };
  if (answer.kind === "explorer") {
    if (!Array.isArray(answer.items) || !whole(answer.tabs)) return undefined;
    if (answer.tabs > 1) return { source, severalTabs: true };
    const items = answer.items.filter((item) => typeof item?.path === "string");
    return {
      source,
      // A zip opened as a folder, a library or the recycle bin lists things with no file behind them.
      files: items.filter((item) => item.folder !== true && item.file === true).map((item) => item.path),
      folders: items.filter((item) => item.folder === true).length,
      virtual: items.filter((item) => item.folder !== true && item.file !== true).length,
    };
  }
  return { source, text: typeof answer.text === "string" ? answer.text : "" };
}

function parse(stdout) {
  try {
    return JSON.parse(stdout.replace(/^\uFEFF/, ""));
  } catch {
    return undefined;
  }
}
