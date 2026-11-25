# B609: start a program inside a Windows job object and report every process it starts. The job's
# completion port says JOB_OBJECT_MSG_NEW_PROCESS with each new pid; its image and its parent are
# read at once (a process that already exited is "?"). Every -EveryMs a line with the job's total
# so far (JobObjectBasicAccountingInformation.TotalProcesses). A child that asks to leave the job
# (CREATE_BREAKAWAY_FROM_JOB: Mizar's session hosts) leaves it, as it would outside one, so what
# Claude Code starts in a host is not counted. Used by scripts/perf/spawn-rate.mjs; JSON lines; ends
# when the program does.
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [string]$Arguments = "",
  [int]$EveryMs = 1000
)

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Job {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr a, string n);
  [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr j, int c, byte[] i, int l);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr j, int c, byte[] i, int l, IntPtr r);
  [DllImport("kernel32.dll")] static extern IntPtr CreateIoCompletionPort(IntPtr f, IntPtr p, UIntPtr k, uint n);
  [DllImport("kernel32.dll")] static extern bool GetQueuedCompletionStatus(IntPtr p, out uint msg, out UIntPtr key, out IntPtr ov, uint ms);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageNameW(IntPtr h, uint f, StringBuilder s, ref uint n);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr h, int c, byte[] b, int l, IntPtr r);
  public static IntPtr J, Port;
  public static void Make() {
    J = CreateJobObjectW(IntPtr.Zero, null);
    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (144 bytes, x64): LimitFlags at 16 = BREAKAWAY_OK (0x800)
    byte[] ext = new byte[144];
    BitConverter.GetBytes(0x800).CopyTo(ext, 16);
    SetInformationJobObject(J, 9, ext, ext.Length);
    // JOBOBJECT_ASSOCIATE_COMPLETION_PORT: key, port
    Port = CreateIoCompletionPort(new IntPtr(-1), IntPtr.Zero, UIntPtr.Zero, 1);
    byte[] acp = new byte[16];
    BitConverter.GetBytes(Port.ToInt64()).CopyTo(acp, 8);
    SetInformationJobObject(J, 7, acp, acp.Length);
  }
  // JOBOBJECT_BASIC_ACCOUNTING_INFORMATION: four 8-byte times, TotalPageFaultCount (32), TotalProcesses (36)
  public static uint Total() {
    byte[] b = new byte[48];
    QueryInformationJobObject(J, 1, b, b.Length, IntPtr.Zero);
    return BitConverter.ToUInt32(b, 36);
  }
  /// The next new process's pid, or 0 when none came within ms.
  public static uint NextNew(uint ms) {
    uint msg; UIntPtr key; IntPtr ov;
    while (GetQueuedCompletionStatus(Port, out msg, out key, out ov, ms)) {
      if (msg == 6) return (uint)ov.ToInt64(); // JOB_OBJECT_MSG_NEW_PROCESS
    }
    return 0;
  }
  /// "image|parent pid|command line" of a live process ("?|0|" when it is gone).
  public static string Describe(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
    if (h == IntPtr.Zero) return "?|0|";
    try {
      var sb = new StringBuilder(1024); uint n = 1024;
      string img = QueryFullProcessImageNameW(h, 0, sb, ref n) ? System.IO.Path.GetFileName(sb.ToString()) : "?";
      byte[] pbi = new byte[48];
      long parent = NtQueryInformationProcess(h, 0, pbi, 48, IntPtr.Zero) == 0 ? BitConverter.ToInt64(pbi, 40) : 0;
      // ProcessCommandLineInformation (60): a UNICODE_STRING, then its text
      byte[] cl = new byte[4096];
      string cmd = "";
      if (NtQueryInformationProcess(h, 60, cl, cl.Length, IntPtr.Zero) == 0) {
        int len = BitConverter.ToUInt16(cl, 0);
        if (len > 0 && 16 + len <= cl.Length) cmd = Encoding.Unicode.GetString(cl, 16, len);
      }
      return img + "|" + parent + "|" + cmd.Replace("|", "/");
    } finally { CloseHandle(h); }
  }
}
"@

[Job]::Make()
$psi = New-Object System.Diagnostics.ProcessStartInfo
$psi.FileName = $Exe
$psi.Arguments = $Arguments
$psi.UseShellExecute = $false
$proc = [System.Diagnostics.Process]::Start($psi)
[void][Job]::AssignProcessToJobObject([Job]::J, $proc.Handle)
Write-Output (ConvertTo-Json -Compress @{ started = $proc.Id })
$names = @{ }
$last = 0
while (-not $proc.HasExited) {
  $pid2 = [Job]::NextNew(200)
  if ($pid2 -ne 0) {
    $d = [Job]::Describe($pid2).Split("|")
    $names[[string]$pid2] = $d[0]
    $parentName = $names[[string]$d[1]]
    if (-not $parentName) { $parentName = if ([int64]$d[1] -eq $proc.Id) { "app" } else { "?" } }
    Write-Output (ConvertTo-Json -Compress @{ t = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); new = $d[0]; parent = $parentName; cmd = $d[2] })
  }
  $now = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  if ($now - $last -ge $EveryMs) {
    $last = $now
    Write-Output (ConvertTo-Json -Compress @{ t = $now; total = [Job]::Total() })
  }
}
