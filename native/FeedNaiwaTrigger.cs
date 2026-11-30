using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace NaiwaNative
{
    internal static class FeedNaiwaTrigger
    {
        private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);
        private const string PIPE_NAME = "feed_naiwa";
        private const string FULL_PIPE_PATH = "\\\\.\\pipe\\feed_naiwa";
        private const int PIPE_CONNECT_TIMEOUT_MS = 350;
        private const uint GENERIC_WRITE = 0x40000000u;
        private const uint OPEN_EXISTING = 3u;
        private const int ERROR_PIPE_BUSY = 231;

        [STAThread]
        private static int Main(string[] args)
        {
            EnablePerMonitorV2DpiAwareness();

            POINT cursor;
            if (!GetCursorPos(out cursor))
            {
                cursor.X = 0;
                cursor.Y = 0;
            }

            if (args == null || args.Length == 0)
            {
                return 0;
            }

            string targetPath = (args[0] ?? string.Empty).Trim();
            if (string.IsNullOrEmpty(targetPath))
            {
                return 0;
            }

            if (TrySendToRunningDaemon(targetPath, cursor.X, cursor.Y))
            {
                return 0;
            }

            TryLaunchElectronApp(targetPath, cursor.X, cursor.Y);
            return 0;
        }

        private static void EnablePerMonitorV2DpiAwareness()
        {
            try
            {
                IntPtr res = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
                if (res != IntPtr.Zero)
                {
                    return;
                }
            }
            catch (EntryPointNotFoundException)
            {
                // Fallback below
            }
            catch
            {
                // Fallback below
            }

            try
            {
                SetProcessDPIAware();
            }
            catch
            {
                // Ignore
            }
        }

        private static bool TrySendToRunningDaemon(string targetPath, int cursorX, int cursorY)
        {
            string jsonLine =
                "{\"targetPath\":" + JsonString(targetPath) +
                ",\"cursorX\":" + cursorX.ToString(CultureInfo.InvariantCulture) +
                ",\"cursorY\":" + cursorY.ToString(CultureInfo.InvariantCulture) +
                "}\n";
            byte[] payload = new UTF8Encoding(false).GetBytes(jsonLine);

            // Primary path: Win32 CreateFileW directly against \\.\pipe\feed_naiwa
            // (matches Node.js/libuv named pipe servers reliably and avoids .NET 4.x
            // NamedPipeClientStream WaitNamedPipeW false-negative timeouts).
            try
            {
                Stopwatch sw = Stopwatch.StartNew();
                while (true)
                {
                    SafeFileHandle handle = CreateFileW(
                        FULL_PIPE_PATH,
                        GENERIC_WRITE,
                        0u,
                        IntPtr.Zero,
                        OPEN_EXISTING,
                        0u,
                        IntPtr.Zero);

                    if (!handle.IsInvalid)
                    {
                        using (handle)
                        using (FileStream stream = new FileStream(handle, FileAccess.Write))
                        {
                            stream.Write(payload, 0, payload.Length);
                            stream.Flush();
                        }
                        return true;
                    }

                    handle.Dispose();
                    int err = Marshal.GetLastWin32Error();
                    int remaining = PIPE_CONNECT_TIMEOUT_MS - (int)sw.ElapsedMilliseconds;
                    if (err == ERROR_PIPE_BUSY && remaining > 0)
                    {
                        WaitNamedPipeW(FULL_PIPE_PATH, remaining);
                        continue;
                    }
                    break;
                }
            }
            catch
            {
                // Fall through to NamedPipeClientStream fallback
            }

            // Secondary fallback: managed NamedPipeClientStream
            try
            {
                using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", PIPE_NAME, PipeDirection.Out))
                {
                    pipe.Connect(150);
                    pipe.Write(payload, 0, payload.Length);
                    pipe.Flush();
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void TryLaunchElectronApp(string targetPath, int cursorX, int cursorY)
        {
            try
            {
                string exePath = Assembly.GetExecutingAssembly().Location;
                string exeDir = Path.GetDirectoryName(exePath);
                if (string.IsNullOrEmpty(exeDir))
                {
                    return;
                }

                string eatArgs =
                    "--eat " + QuoteWindowsArg(targetPath) +
                    " --cx " + cursorX.ToString(CultureInfo.InvariantCulture) +
                    " --cy " + cursorY.ToString(CultureInfo.InvariantCulture);

                // 1. Packaged Windows app layout:
                //    <installDir>\resources\native\feed_naiwa_trigger.exe -> <installDir>\FeedNaiwa.exe
                //    (or fallback <installDir>\native\feed_naiwa_trigger.exe -> <installDir>\FeedNaiwa.exe)
                string[] packagedCandidates = new string[]
                {
                    Path.GetFullPath(Path.Combine(exeDir, "..", "..", "FeedNaiwa.exe")),
                    Path.GetFullPath(Path.Combine(exeDir, "..", "FeedNaiwa.exe"))
                };

                for (int i = 0; i < packagedCandidates.Length; i++)
                {
                    string packagedExe = packagedCandidates[i];
                    if (File.Exists(packagedExe))
                    {
                        ProcessStartInfo packagedPsi = new ProcessStartInfo();
                        packagedPsi.FileName = packagedExe;
                        packagedPsi.Arguments = eatArgs;
                        packagedPsi.WorkingDirectory = Path.GetDirectoryName(packagedExe);
                        packagedPsi.UseShellExecute = false;
                        packagedPsi.CreateNoWindow = true;

                        Process.Start(packagedPsi);
                        return;
                    }
                }

                // 2. Development layout:
                //    <projectRoot>\native\feed_naiwa_trigger.exe -> <projectRoot>\node_modules\electron\dist\electron.exe
                DirectoryInfo parent = Directory.GetParent(exeDir);
                if (parent == null)
                {
                    return;
                }

                string projectRoot = parent.FullName;
                string electronExe = Path.Combine(projectRoot, "node_modules", "electron", "dist", "electron.exe");
                if (!File.Exists(electronExe))
                {
                    return;
                }

                ProcessStartInfo devPsi = new ProcessStartInfo();
                devPsi.FileName = electronExe;
                devPsi.Arguments = QuoteWindowsArg(projectRoot) + " " + eatArgs;
                devPsi.WorkingDirectory = projectRoot;
                devPsi.UseShellExecute = false;
                devPsi.CreateNoWindow = true;

                Process.Start(devPsi);
            }
            catch
            {
                // Never show an unhandled exception popup from a WinExe context-menu trigger
            }
        }

        private static string QuoteWindowsArg(string arg)
        {
            if (arg == null)
            {
                return "\"\"";
            }

            StringBuilder sb = new StringBuilder(arg.Length + 4);
            sb.Append('"');
            int backslashes = 0;

            for (int i = 0; i < arg.Length; i++)
            {
                char c = arg[i];
                if (c == '\\')
                {
                    backslashes++;
                }
                else if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0)
                    {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(c);
                }
            }

            if (backslashes > 0)
            {
                sb.Append('\\', backslashes * 2);
            }

            sb.Append('"');
            return sb.ToString();
        }

        private static string JsonString(string value)
        {
            if (value == null)
            {
                return "null";
            }

            StringBuilder sb = new StringBuilder(value.Length + 8);
            sb.Append('"');
            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\b': sb.Append("\\b"); break;
                    case '\f': sb.Append("\\f"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int X;
            public int Y;
        }

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFileW(
            string lpFileName,
            uint dwDesiredAccess,
            uint dwShareMode,
            IntPtr lpSecurityAttributes,
            uint dwCreationDisposition,
            uint dwFlagsAndAttributes,
            IntPtr hTemplateFile);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool WaitNamedPipeW(string lpNamedPipeName, int nTimeOut);
    }
}
