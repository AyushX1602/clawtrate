// Windows: one folder into the Recycle Bin, asked of Windows itself. Nothing in the engine uses it
// yet: it is here for the checks that show how Windows answers.
//
// The engine has no window and none of Electron's calls, so it starts Windows PowerShell with the
// fixed script below, as it does for a bot's skill links (junctions.ts). No path is in the command
// line: the folder, its ids and the step go in environment variables. The script asks through
// Windows' own `IFileOperation`, which tells, for each entry, whether it can go to the bin just
// before it is touched, and where it went after.
//
// There are two steps. `look` rehearses the move: Windows says whether the folder can go to the
// bin, and is always told to stop there. `move` goes on, and only while Windows says that this very
// folder, by its volume serial number and file index, goes to the bin. Anything else is told to
// stop: another folder at the path, an entry inside the folder, or a folder Windows would delete.
// The folder above is held while Windows works, so the path can't lead to another one meanwhile.
//
// The answer `in` means that the folder at the place Windows named has the same ids. Windows gets
// no permission to delete for good: if it would after all, it has to warn first
// (`FOF_WANTNUKEWARNING`). With nobody there to answer, the script is stopped after its time
// (`RECYCLE_ASKED_MS`).
import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { SeenId } from "./junctions.ts";

/**
 * What came of a step:
 * - `can`: a rehearsal, and Windows would put the folder in the bin.
 * - `cannot`: Windows would not put it there, and was stopped. The folder is where it was.
 * - `in`: the folder is in the bin, at `place`.
 * - `stays`: it did not go for another reason, such as an open file. It is where it was.
 * - `changed`: the folder at the path is not the one asked for. Nothing was asked of Windows.
 * - `gone`: it is neither at its path nor at a place in the bin.
 * - `none`: no whole answer. Only a look at the disk can say where the folder is.
 */
export type RecycleAnswer = "can" | "cannot" | "in" | "stays" | "changed" | "gone" | "none";

export interface Recycled {
  answer: RecycleAnswer;
  /** Where in the bin the folder is, for `in`. */
  place?: string;
  /** What Windows said on the way, a line for each thing, in its own numbers. */
  told: string[];
}

/** How long a step may take, the start of Windows PowerShell and its compiler included. */
export const RECYCLE_TIMEOUT_MS = 60_000;

/**
 * How long Windows may take once it was first asked: longer, and it waits for someone to answer.
 * Counted from there, a slow start of PowerShell isn't taken for that.
 */
export const RECYCLE_ASKED_MS = 15_000;

/** The most an answer may hold, in characters. */
const ANSWER_MAX = 64_000;

/**
 * The script's C#, for the compiler every Windows has (C# 5). A method without parameters in the
 * first and the third interface is never called: it only keeps its place among the others.
 */
const SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

[ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IShellItem {
  void BindToHandler();
  void GetParent();
  [PreserveSig] int GetDisplayName(uint form, out IntPtr name);
}

[ComImport, Guid("04b0f1a7-9490-44bc-96e1-4296a31252e2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface ISink {
  [PreserveSig] int StartOperations();
  [PreserveSig] int FinishOperations(int result);
  [PreserveSig] int PreRenameItem(uint flags, IntPtr item, IntPtr name);
  [PreserveSig] int PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr made);
  [PreserveSig] int PreMoveItem(uint flags, IntPtr item, IntPtr to, IntPtr name);
  [PreserveSig] int PostMoveItem(uint flags, IntPtr item, IntPtr to, IntPtr name, int result, IntPtr made);
  [PreserveSig] int PreCopyItem(uint flags, IntPtr item, IntPtr to, IntPtr name);
  [PreserveSig] int PostCopyItem(uint flags, IntPtr item, IntPtr to, IntPtr name, int result, IntPtr made);
  [PreserveSig] int PreDeleteItem(uint flags, IShellItem item);
  [PreserveSig] int PostDeleteItem(uint flags, IShellItem item, int result, IShellItem made);
  [PreserveSig] int PreNewItem(uint flags, IntPtr to, IntPtr name);
  [PreserveSig] int PostNewItem(uint flags, IntPtr to, IntPtr name, IntPtr template, uint attributes, int result, IntPtr made);
  [PreserveSig] int UpdateProgress(uint total, uint done);
  [PreserveSig] int ResetTimer();
  [PreserveSig] int PauseTimer();
  [PreserveSig] int ResumeTimer();
}

[ComImport, Guid("947aab5f-0a5c-4c13-b4d6-4bf7836fc9f8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IFileOperation {
  void Advise();
  void Unadvise();
  void SetOperationFlags(uint flags);
  void SetProgressMessage();
  void SetProgressDialog();
  void SetProperties();
  void SetOwnerWindow();
  void ApplyPropertiesToItem();
  void ApplyPropertiesToItems();
  void RenameItem();
  void RenameItems();
  void MoveItem();
  void MoveItems();
  void CopyItem();
  void CopyItems();
  void DeleteItem(IShellItem item, ISink sink);
  void DeleteItems();
  void NewItem();
  [PreserveSig] int PerformOperations();
  void GetAnyOperationsAborted([MarshalAs(UnmanagedType.Bool)] out bool aborted);
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public class Bin : ISink {
  [StructLayout(LayoutKind.Sequential)]
  struct Info {
    public uint attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME created, accessed, written;
    public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
  }
  [DllImport("kernel32", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
    uint creation, uint flags, IntPtr template);
  [DllImport("kernel32")]
  static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
  [DllImport("shell32", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr context, ref Guid kind,
    [MarshalAs(UnmanagedType.Interface)] out IShellItem item);

  const int STOP = unchecked((int)0x80004004);
  string id;
  bool move, asked, marked;
  string place;

  static void Say(string line) { Console.Out.WriteLine(line); }
  static string Hex(int number) { return number.ToString("x8"); }

  // A folder's or a file's handle, never a link's target: 0x02200000 opens a folder and the link itself.
  static SafeFileHandle Open(string path, uint access, uint share) {
    return CreateFileW(path, access, share, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
  }

  // The ids of the real folder at a path, or "" where there is none or its volume keeps no ids.
  static string IdAt(string path) {
    if (path == null) return "";
    using (var handle = Open(path, 0x80, 7)) {
      Info info;
      if (handle.IsInvalid || !GetFileInformationByHandle(handle, out info)) return "";
      ulong index = ((ulong)info.indexHigh << 32) | info.indexLow;
      if ((info.attributes & 0x410) != 0x10 || info.volume == 0 || index == 0 || index == ulong.MaxValue) return "";
      return info.volume + " " + index;
    }
  }

  // Where Windows says an entry is: its path on the disk (SIGDN_FILESYSPATH).
  static string Where(IShellItem item) {
    IntPtr name;
    if (item == null || item.GetDisplayName(0x80058000, out name) < 0) return null;
    try { return Marshal.PtrToStringUni(name); } finally { Marshal.FreeCoTaskMem(name); }
  }

  public int PreDeleteItem(uint flags, IShellItem item) {
    // Asked about the folder itself, or about an entry inside it, as in a delete one by one.
    bool own = IdAt(Where(item)) == id;
    bool bin = (flags & 0x80) != 0; // TSF_DELETE_RECYCLE_IF_POSSIBLE
    Say("before " + Hex((int)flags) + (own ? " folder" : " other"));
    if (!asked) { asked = true; marked = own && bin; }
    return move && own && bin ? 0 : STOP;
  }

  public int PostDeleteItem(uint flags, IShellItem item, int result, IShellItem made) {
    Say("after " + Hex((int)flags) + " " + Hex(result) + (made == null ? " nowhere" : " somewhere"));
    if (made != null && place == null) place = Where(made);
    return 0;
  }

  public int FinishOperations(int result) { Say("finished " + Hex(result)); return 0; }
  public int StartOperations() { return 0; }
  public int UpdateProgress(uint total, uint done) { return 0; }
  public int ResetTimer() { return 0; }
  public int PauseTimer() { return 0; }
  public int ResumeTimer() { return 0; }
  // Nothing else was asked for, so nothing else may start.
  public int PreRenameItem(uint flags, IntPtr item, IntPtr name) { return STOP; }
  public int PreMoveItem(uint flags, IntPtr item, IntPtr to, IntPtr name) { return STOP; }
  public int PreCopyItem(uint flags, IntPtr item, IntPtr to, IntPtr name) { return STOP; }
  public int PreNewItem(uint flags, IntPtr to, IntPtr name) { return STOP; }
  public int PostRenameItem(uint flags, IntPtr item, IntPtr name, int result, IntPtr made) { return 0; }
  public int PostMoveItem(uint flags, IntPtr item, IntPtr to, IntPtr name, int result, IntPtr made) { return 0; }
  public int PostCopyItem(uint flags, IntPtr item, IntPtr to, IntPtr name, int result, IntPtr made) { return 0; }
  public int PostNewItem(uint flags, IntPtr to, IntPtr name, IntPtr template, uint attributes, int result, IntPtr made) { return 0; }

  public static string Run(string folder, string id, bool move) {
    // Held to pass through, which Windows checks its sharing against, and not shared for removal:
    // the folder above can't be renamed or replaced until this ends.
    using (var above = Open(System.IO.Path.GetDirectoryName(folder), 0x001000a0, 3)) {
      if (above.IsInvalid) { Say("above " + Marshal.GetLastWin32Error()); return "stays"; }
      if (IdAt(folder) != id) return "changed";
      var bin = new Bin();
      bin.id = id;
      bin.move = move;
      var kind = typeof(IShellItem).GUID;
      IShellItem item;
      SHCreateItemFromParsingName(folder, IntPtr.Zero, ref kind, out item);
      var work = (IFileOperation)Activator.CreateInstance(
        Type.GetTypeFromCLSID(new Guid("3ad05575-8857-4850-9277-11b85bdb8e09")));
      // FOF_SILENT, FOF_NOCONFIRMATION, FOF_NOCONFIRMMKDIR and FOF_NOERRORUI: no window.
      // FOF_NO_CONNECTED_ELEMENTS: this folder alone, not a page of the same name beside it.
      // FOF_WANTNUKEWARNING: no yes to a delete for good. FOFX_RECYCLEONDELETE: into the bin.
      // FOFX_EARLYFAILURE: stop at the first error. An administrator prompt is not asked for.
      work.SetOperationFlags(0x00186614);
      work.DeleteItem(item, bin);
      int result = work.PerformOperations();
      bool aborted;
      work.GetAnyOperationsAborted(out aborted);
      Say("ended " + Hex(result) + (aborted ? " aborted" : " whole"));
      if (bin.place != null && IdAt(bin.place) == id)
        return "in " + Convert.ToBase64String(System.Text.Encoding.Unicode.GetBytes(bin.place));
      if (IdAt(folder) != id) return "gone";
      if (!bin.asked) return "stays";
      if (!bin.marked) return "cannot";
      return move ? "stays" : "can";
    }
  }
}
`;

// The compiler is started through .NET itself: PowerShell's own command for it first loads a module,
// which can take many seconds.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $options = [CodeDom.Compiler.CompilerParameters]::new()
  $options.GenerateInMemory = $true
  $built = [Microsoft.CSharp.CSharpCodeProvider]::new().CompileAssemblyFromSource($options, @'
THE C#
'@)
  foreach ($problem in $built.Errors) {
    if (-not $problem.IsWarning) {
      [Console]::Out.WriteLine("compiler $($problem.ErrorNumber) line $($problem.Line)")
    }
  }
  $type = $built.CompiledAssembly.GetType('Bin')
  $move = $env:CLAWTRATE_RECYCLE_STEP -ceq 'move'
  $answer = $type::Run($env:CLAWTRATE_RECYCLE_FOLDER, $env:CLAWTRATE_RECYCLE_ID, $move)
  [Console]::Out.WriteLine("answer $answer")
} catch {
  $why = $_.Exception.GetBaseException()
  [Console]::Out.WriteLine("error $($why.GetType().Name) $($why.HResult.ToString('x8'))")
  exit 1
}
exit 0
`;

/** The arguments: the script and nothing else, in the single-threaded kind of start the call needs. */
const ARGS = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-Sta",
  "-EncodedCommand",
  Buffer.from(
    SCRIPT.replace("THE C#", () => SOURCE.trim()).replace(/^[ \t]*\/\/.*\n|^[ \t]+/gm, ""),
    "utf16le",
  ).toString("base64"),
];

/** The script's whole answer: what Windows said, then one `answer` line. Anything else is `none`. */
function readAnswer(said: string, whole: boolean): Recycled {
  const told = said.split(/\r?\n/).filter(Boolean);
  const last = /^answer (can|cannot|in|stays|changed|gone)(?: ([A-Za-z0-9+/=]+))?$/.exec(
    told.at(-1) ?? "",
  );
  if (!whole || last === null) return { answer: "none", told };
  told.pop();
  const answer = last[1] as RecycleAnswer;
  if ((answer === "in") !== (last[2] !== undefined)) return { answer: "none", told };
  if (last[2] === undefined) return { answer, told };
  return { answer, place: Buffer.from(last[2], "base64").toString("utf16le"), told };
}

/**
 * Rehearses (`look`) or makes (`move`) the way of `folder`, a whole path whose folder must still be
 * the one seen as `id`, into the Recycle Bin (see the top of this file). Never rejects: a script that
 * can't start, ends early or takes longer than its times above is answered as `none`.
 */
export function recycle(folder: string, id: SeenId, step: "look" | "move"): Promise<Recycled> {
  return new Promise((settle) => {
    const none = (why: string) => settle({ answer: "none", told: [why] });
    let child: ReturnType<typeof spawn>;
    try {
      // The kernel's own link to the folder Windows started from, as in junctions.ts.
      const root = realpathSync.native("\\\\?\\GLOBALROOT\\SystemRoot");
      child = spawn(join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ARGS, {
        env: {
          SystemRoot: root,
          CLAWTRATE_RECYCLE_FOLDER: folder,
          CLAWTRATE_RECYCLE_ID: `${id.dev} ${id.ino}`,
          CLAWTRATE_RECYCLE_STEP: step,
        },
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return none("not started");
    }
    let said = "";
    let whole = true;
    const stop = () => {
      whole = false;
      child.kill();
    };
    const late = () => {
      said += "\nout of time\n";
      stop();
    };
    let timer = setTimeout(late, RECYCLE_TIMEOUT_MS);
    let asked = false;
    child.on("error", () => {
      clearTimeout(timer);
      if (child.pid === undefined) none("not started");
    });
    child.stdout?.setEncoding("latin1");
    child.stdout?.on("data", (chunk: string) => {
      said += chunk;
      if (said.length > ANSWER_MAX) return stop();
      if (asked || !whole || !/^before /m.test(said)) return;
      asked = true;
      clearTimeout(timer);
      timer = setTimeout(late, RECYCLE_ASKED_MS);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      settle(readAnswer(said, whole && code === 0));
    });
  });
}
