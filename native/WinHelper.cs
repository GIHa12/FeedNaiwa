using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows;
using System.Windows.Automation;

namespace NaiwaNative
{
    internal static class WinHelper
    {
        // DPI Awareness
        private static readonly IntPtr DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = new IntPtr(-4);

        // Known Folder IDs
        private static readonly Guid FOLDERID_Desktop = new Guid("B4BFCC3A-DB2C-424C-B029-7FE99A87C641");
        private static readonly Guid FOLDERID_PublicDesktop = new Guid("C4AA340D-F20F-4863-AFEF-F87EF2E6BA25");

        // Shell COM GUIDs
        private static readonly Guid CLSID_ShellWindows = new Guid("9BA05972-F6A8-11CF-A442-00A0C90A8F39");
        private static readonly Guid SID_STopLevelBrowser = new Guid("4C96BE40-915C-11CF-99D3-00AA004AE837");
        private static readonly Guid IID_IShellBrowser = new Guid("000214E2-0000-0000-C000-000000000046");
        private static readonly Guid IID_IShellFolder = new Guid("000214E6-0000-0000-C000-000000000046");
        private static readonly Guid IID_IImageList = new Guid("46EB5926-582E-4017-9FDF-E8998DAA0950");

        // Shell Constants
        private const int CSIDL_DESKTOP = 0;
        private const int SWC_DESKTOP = 8;
        private const int SWFO_NEEDDISPATCH = 1;
        private const uint SVGIO_ALLVIEW = 0x2;
        private const uint SHGDN_FORPARSING = 0x8000;
        private const uint LVM_GETITEMSPACING = 0x1033;

        // Icon extraction constants
        private const uint SHGFI_ICON = 0x000000100;
        private const uint SHGFI_LARGEICON = 0x000000000;
        private const uint SHGFI_USEFILEATTRIBUTES = 0x000000010;
        private const uint SHGFI_SYSICONINDEX = 0x000004000;
        private const uint FILE_ATTRIBUTE_DIRECTORY = 0x00000010;
        private const uint FILE_ATTRIBUTE_NORMAL = 0x00000080;
        private const int SHIL_EXTRALARGE = 0x2;
        private const int SHIL_JUMBO = 0x4;
        private const int ILD_TRANSPARENT = 0x00000001;

        // SHFileOperation constants
        private const uint FO_DELETE = 0x0003;
        private const ushort FOF_SILENT = 0x0004;
        private const ushort FOF_NOCONFIRMATION = 0x0010;
        private const ushort FOF_ALLOWUNDO = 0x0040;
        private const ushort FOF_NOERRORUI = 0x0400;

        [STAThread]
        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            EnablePerMonitorV2DpiAwareness();

            if (args == null || args.Length < 2)
            {
                Console.WriteLine("{\"ok\":false,\"code\":-1,\"error\":\"参数不足：用法 win_helper.exe locate <filepath> [cursorX] [cursorY] 或 win_helper.exe recycle <filepath>\"}");
                return 1;
            }

            string cmd = (args[0] ?? string.Empty).Trim().ToLowerInvariant();
            string rawPath = args[1] ?? string.Empty;

            try
            {
                if (cmd == "locate")
                {
                    int? cursorX = null;
                    int? cursorY = null;
                    if (args.Length >= 4)
                    {
                        int parsedX;
                        int parsedY;
                        if (int.TryParse(args[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedX) &&
                            int.TryParse(args[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out parsedY))
                        {
                            cursorX = parsedX;
                            cursorY = parsedY;
                        }
                    }
                    return RunLocate(rawPath, cursorX, cursorY);
                }
                else if (cmd == "recycle")
                {
                    return RunRecycle(rawPath);
                }
                else
                {
                    Console.WriteLine("{\"ok\":false,\"code\":-1,\"error\":" + JsonString("未知子命令：" + cmd) + "}");
                    return 1;
                }
            }
            catch (Exception ex)
            {
                if (cmd == "locate")
                {
                    POINT pt;
                    GetCursorPos(out pt);
                    string fallbackJson = BuildLocateJson(
                        false,
                        false,
                        "cursor",
                        pt.X,
                        pt.Y,
                        84,
                        96,
                        SafeFileName(rawPath),
                        rawPath,
                        false,
                        string.Empty);
                    Console.WriteLine(fallbackJson);
                    return 0;
                }

                Console.WriteLine("{\"ok\":false,\"code\":-1,\"error\":" + JsonString("执行异常：" + ex.Message) + "}");
                return 0;
            }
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
                // Older Windows version fallback below
            }
            catch
            {
                // Ignore and fall back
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

        private static int RunLocate(string rawPath, int? cursorX, int? cursorY)
        {
            string fullPath = NormalizeTargetPath(rawPath);
            bool isDirectory = Directory.Exists(fullPath);
            bool exists = isDirectory || File.Exists(fullPath);
            string fileName = SafeFileName(fullPath);

            bool isOnDesktop = IsPathDirectlyOnDesktop(fullPath);
            string iconBase64 = ExtractIconBase64(fullPath, isDirectory, exists);

            DesktopHit hit = null;
            if (isOnDesktop && exists)
            {
                hit = TryLocateViaShellCom(fullPath);
                if (hit == null)
                {
                    hit = TryLocateViaUiAutomation(fileName);
                }
            }

            if (hit != null)
            {
                Console.WriteLine(BuildLocateJson(
                    true,
                    true,
                    hit.Source,
                    hit.X,
                    hit.Y,
                    hit.Width,
                    hit.Height,
                    fileName,
                    fullPath,
                    isDirectory,
                    iconBase64));
                return 0;
            }

            int finalX;
            int finalY;
            if (cursorX.HasValue && cursorY.HasValue)
            {
                finalX = cursorX.Value;
                finalY = cursorY.Value;
            }
            else
            {
                POINT pt;
                if (GetCursorPos(out pt))
                {
                    finalX = pt.X;
                    finalY = pt.Y;
                }
                else
                {
                    finalX = 0;
                    finalY = 0;
                }
            }

            Console.WriteLine(BuildLocateJson(
                exists,
                false,
                "cursor",
                finalX,
                finalY,
                84,
                96,
                fileName,
                fullPath,
                isDirectory,
                iconBase64));
            return 0;
        }

        private static int RunRecycle(string rawPath)
        {
            if (string.IsNullOrWhiteSpace(rawPath))
            {
                Console.WriteLine("{\"ok\":false,\"code\":2,\"error\":\"无效的目标路径 (错误码 2)\"}");
                return 0;
            }

            string fullPath = NormalizeTargetPath(rawPath);
            if (IsDriveRoot(fullPath))
            {
                Console.WriteLine("{\"ok\":false,\"code\":5,\"error\":\"为保护系统安全，禁止删除磁盘根目录 (错误码 5)\"}");
                return 0;
            }

            bool isDirectory = Directory.Exists(fullPath);
            bool exists = isDirectory || File.Exists(fullPath);
            if (!exists)
            {
                Console.WriteLine("{\"ok\":false,\"code\":2,\"error\":\"目标文件或文件夹不存在 (错误码 2)\"}");
                return 0;
            }

            IntPtr pFrom = IntPtr.Zero;
            try
            {
                pFrom = AllocDoubleNullUnicode(fullPath);

                SHFILEOPSTRUCTW op = new SHFILEOPSTRUCTW();
                op.hwnd = IntPtr.Zero;
                op.wFunc = FO_DELETE;
                op.pFrom = pFrom;
                op.pTo = IntPtr.Zero;
                op.fFlags = (ushort)(FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI);
                op.fAnyOperationsAborted = false;
                op.hNameMappings = IntPtr.Zero;
                op.lpszProgressTitle = IntPtr.Zero;

                int ret = SHFileOperationW(ref op);
                bool stillExists = isDirectory ? Directory.Exists(fullPath) : File.Exists(fullPath);

                if (ret == 0 && !op.fAnyOperationsAborted && !stillExists)
                {
                    Console.WriteLine("{\"ok\":true,\"code\":0,\"error\":null}");
                    return 0;
                }

                int errorCode = ret != 0 ? ret : (op.fAnyOperationsAborted ? 1223 : 32);
                string reason = DescribeRecycleError(errorCode, op.fAnyOperationsAborted, stillExists);
                Console.WriteLine("{\"ok\":false,\"code\":" + errorCode.ToString(CultureInfo.InvariantCulture) + ",\"error\":" + JsonString(reason) + "}");
                return 0;
            }
            catch (Exception ex)
            {
                Console.WriteLine("{\"ok\":false,\"code\":-1,\"error\":" + JsonString("移入回收站时发生异常：" + ex.Message + " (错误码 -1)") + "}");
                return 0;
            }
            finally
            {
                if (pFrom != IntPtr.Zero)
                {
                    Marshal.FreeHGlobal(pFrom);
                }
            }
        }

        private static string DescribeRecycleError(int code, bool aborted, bool stillExists)
        {
            if (aborted || code == 1223)
            {
                return "操作被系统取消或中断 (错误码 " + code + ")";
            }
            if (code == 2 || code == 3 || code == 0x7C)
            {
                return "找不到目标文件或路径无效 (错误码 " + code + ")";
            }
            if (code == 5 || code == 0x78)
            {
                return "权限不足，无法移入回收站 (错误码 " + code + ")";
            }
            if (code == 32 || code == 33 || code == 0x71)
            {
                return "文件正被其他程序占用，奶蛙咬不动 (错误码 " + code + ")";
            }
            if (stillExists)
            {
                return "未能将文件移入回收站，可能被其他程序锁定或受系统保护 (错误码 " + code + ")";
            }
            return "移入回收站失败 (错误码 " + code + ")";
        }

        private static IntPtr AllocDoubleNullUnicode(string text)
        {
            byte[] chars = Encoding.Unicode.GetBytes(text);
            // Append two UTF-16 null terminators (4 zero bytes)
            byte[] buffer = new byte[chars.Length + 4];
            Buffer.BlockCopy(chars, 0, buffer, 0, chars.Length);
            IntPtr ptr = Marshal.AllocHGlobal(buffer.Length);
            Marshal.Copy(buffer, 0, ptr, buffer.Length);
            return ptr;
        }

        private static string NormalizeTargetPath(string rawPath)
        {
            string cleaned = (rawPath ?? string.Empty).Trim().Trim('"');
            if (string.IsNullOrEmpty(cleaned))
            {
                return string.Empty;
            }

            try
            {
                string full = Path.GetFullPath(cleaned);
                full = TrimTrailingSeparators(full);
                if (File.Exists(full) || Directory.Exists(full))
                {
                    string longPath = TryGetLongPathName(full);
                    if (!string.IsNullOrEmpty(longPath))
                    {
                        full = TrimTrailingSeparators(longPath);
                    }
                }
                return full;
            }
            catch
            {
                return TrimTrailingSeparators(cleaned);
            }
        }

        private static string TryGetLongPathName(string path)
        {
            try
            {
                StringBuilder sb = new StringBuilder(1024);
                uint len = GetLongPathNameW(path, sb, (uint)sb.Capacity);
                if (len > 0 && len < sb.Capacity)
                {
                    return sb.ToString();
                }
                if (len >= sb.Capacity)
                {
                    StringBuilder big = new StringBuilder((int)len + 2);
                    uint len2 = GetLongPathNameW(path, big, (uint)big.Capacity);
                    if (len2 > 0 && len2 < big.Capacity)
                    {
                        return big.ToString();
                    }
                }
            }
            catch
            {
                // Ignore
            }
            return path;
        }

        private static string TrimTrailingSeparators(string path)
        {
            if (string.IsNullOrEmpty(path))
            {
                return string.Empty;
            }
            string root = null;
            try
            {
                root = Path.GetPathRoot(path);
            }
            catch
            {
                root = null;
            }
            if (!string.IsNullOrEmpty(root) && string.Equals(path, root, StringComparison.OrdinalIgnoreCase))
            {
                return path;
            }
            return path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }

        private static bool IsDriveRoot(string path)
        {
            if (string.IsNullOrEmpty(path))
            {
                return false;
            }
            try
            {
                string root = Path.GetPathRoot(path);
                if (string.IsNullOrEmpty(root))
                {
                    return false;
                }
                string a = path.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string b = root.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static string SafeFileName(string fullPath)
        {
            if (string.IsNullOrEmpty(fullPath))
            {
                return string.Empty;
            }
            try
            {
                string trimmed = TrimTrailingSeparators(fullPath);
                string name = Path.GetFileName(trimmed);
                return string.IsNullOrEmpty(name) ? trimmed : name;
            }
            catch
            {
                return fullPath;
            }
        }

        private static bool IsPathDirectlyOnDesktop(string fullPath)
        {
            if (string.IsNullOrEmpty(fullPath))
            {
                return false;
            }

            string parentDir;
            try
            {
                parentDir = Path.GetDirectoryName(TrimTrailingSeparators(fullPath));
            }
            catch
            {
                return false;
            }

            if (string.IsNullOrEmpty(parentDir))
            {
                return false;
            }

            string normalizedParent = NormalizeDirForCompare(parentDir);

            string userDesktop = GetKnownFolderPathSafe(FOLDERID_Desktop);
            if (string.IsNullOrEmpty(userDesktop))
            {
                userDesktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
            }
            if (!string.IsNullOrEmpty(userDesktop) &&
                string.Equals(normalizedParent, NormalizeDirForCompare(userDesktop), StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            string commonDesktop = Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory);
            if (!string.IsNullOrEmpty(commonDesktop) &&
                string.Equals(normalizedParent, NormalizeDirForCompare(commonDesktop), StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            string publicDesktop = GetKnownFolderPathSafe(FOLDERID_PublicDesktop);
            if (!string.IsNullOrEmpty(publicDesktop) &&
                string.Equals(normalizedParent, NormalizeDirForCompare(publicDesktop), StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }

            return false;
        }

        private static string NormalizeDirForCompare(string dirPath)
        {
            try
            {
                string full = Path.GetFullPath(dirPath);
                if (Directory.Exists(full))
                {
                    full = TryGetLongPathName(full);
                }
                return TrimTrailingSeparators(full);
            }
            catch
            {
                return TrimTrailingSeparators(dirPath);
            }
        }

        private static string GetKnownFolderPathSafe(Guid folderId)
        {
            IntPtr ptr = IntPtr.Zero;
            try
            {
                int hr = SHGetKnownFolderPath(ref folderId, 0, IntPtr.Zero, out ptr);
                if (hr == 0 && ptr != IntPtr.Zero)
                {
                    return Marshal.PtrToStringUni(ptr);
                }
            }
            catch
            {
                // Ignore
            }
            finally
            {
                if (ptr != IntPtr.Zero)
                {
                    Marshal.FreeCoTaskMem(ptr);
                }
            }
            return null;
        }

        private sealed class DesktopHit
        {
            public string Source;
            public int X;
            public int Y;
            public int Width;
            public int Height;
        }

        private static DesktopHit TryLocateViaShellCom(string targetFullPath)
        {
            object shellWindowsObj = null;
            object dispObj = null;
            object browserObj = null;
            IShellView shellView = null;
            object folderObj = null;
            IntPtr strretPtr = IntPtr.Zero;

            try
            {
                Type shellWindowsType = Type.GetTypeFromCLSID(CLSID_ShellWindows);
                if (shellWindowsType == null)
                {
                    return null;
                }

                shellWindowsObj = Activator.CreateInstance(shellWindowsType);
                IShellWindows shellWindows = shellWindowsObj as IShellWindows;
                if (shellWindows == null)
                {
                    return null;
                }

                object loc = CSIDL_DESKTOP;
                object locRoot = null;
                int desktopHwnd;
                dispObj = shellWindows.FindWindowSW(ref loc, ref locRoot, SWC_DESKTOP, out desktopHwnd, SWFO_NEEDDISPATCH);
                if (dispObj == null)
                {
                    return null;
                }

                IServiceProvider serviceProvider = dispObj as IServiceProvider;
                if (serviceProvider == null)
                {
                    return null;
                }

                Guid sid = SID_STopLevelBrowser;
                Guid iidBrowser = IID_IShellBrowser;
                if (serviceProvider.QueryService(ref sid, ref iidBrowser, out browserObj) != 0 || browserObj == null)
                {
                    return null;
                }

                IShellBrowser shellBrowser = browserObj as IShellBrowser;
                if (shellBrowser == null)
                {
                    return null;
                }

                if (shellBrowser.QueryActiveShellView(out shellView) != 0 || shellView == null)
                {
                    return null;
                }

                IFolderView folderView = shellView as IFolderView;
                if (folderView == null)
                {
                    return null;
                }

                Guid iidFolder = IID_IShellFolder;
                if (folderView.GetFolder(ref iidFolder, out folderObj) != 0 || folderObj == null)
                {
                    return null;
                }

                IShellFolder shellFolder = folderObj as IShellFolder;
                if (shellFolder == null)
                {
                    return null;
                }

                int count;
                if (folderView.ItemCount(SVGIO_ALLVIEW, out count) != 0 || count <= 0)
                {
                    return null;
                }

                // Allocate 512 bytes for STRRET (272 bytes on x64, extra margin for safety)
                strretPtr = Marshal.AllocCoTaskMem(512);
                byte[] zeroBuf = new byte[512];
                StringBuilder nameBuf = new StringBuilder(1024);

                string targetNormalized = NormalizeTargetPath(targetFullPath);

                for (int i = 0; i < count; i++)
                {
                    IntPtr pidl = IntPtr.Zero;
                    try
                    {
                        if (folderView.Item(i, out pidl) != 0 || pidl == IntPtr.Zero)
                        {
                            continue;
                        }

                        Marshal.Copy(zeroBuf, 0, strretPtr, zeroBuf.Length);
                        if (shellFolder.GetDisplayNameOf(pidl, SHGDN_FORPARSING, strretPtr) != 0)
                        {
                            continue;
                        }

                        nameBuf.Length = 0;
                        if (StrRetToBufW(strretPtr, pidl, nameBuf, (uint)nameBuf.Capacity) != 0)
                        {
                            continue;
                        }

                        string itemPath = nameBuf.ToString();
                        if (string.IsNullOrEmpty(itemPath))
                        {
                            continue;
                        }

                        if (!PathsMatch(itemPath, targetNormalized))
                        {
                            continue;
                        }

                        POINT itemPos;
                        if (folderView.GetItemPosition(pidl, out itemPos) != 0)
                        {
                            return null;
                        }

                        // Retrieve visible Shell display name (matches UIA ListItem Name even when extensions are hidden)
                        string displayName = string.Empty;
                        Marshal.Copy(zeroBuf, 0, strretPtr, zeroBuf.Length);
                        if (shellFolder.GetDisplayNameOf(pidl, 0u, strretPtr) == 0)
                        {
                            nameBuf.Length = 0;
                            if (StrRetToBufW(strretPtr, pidl, nameBuf, (uint)nameBuf.Capacity) == 0)
                            {
                                displayName = nameBuf.ToString();
                            }
                        }

                        IntPtr shellViewHwnd = IntPtr.Zero;
                        shellView.GetWindow(out shellViewHwnd);
                        IntPtr listViewHwnd = ResolveDesktopListViewHwnd(shellViewHwnd);
                        IntPtr coordHwnd = listViewHwnd != IntPtr.Zero ? listViewHwnd : shellViewHwnd;

                        POINT screenTopLeft = itemPos;
                        if (coordHwnd != IntPtr.Zero)
                        {
                            ClientToScreen(coordHwnd, ref screenTopLeft);
                        }

                        int tileWidth;
                        int tileHeight;
                        int iconSize;
                        double dpiScale;
                        EstimateDesktopTileMetrics(folderView, shellView as IFolderView2, coordHwnd, out tileWidth, out tileHeight, out iconSize, out dpiScale);

                        // Try fast exact BoundingRectangle refinement on the ListView item anchored at screenTopLeft
                        DesktopHit refined = TryRefineShellComHitWithUia(coordHwnd, screenTopLeft, displayName, SafeFileName(targetNormalized), tileWidth, tileHeight);
                        if (refined != null)
                        {
                            refined.Source = "shell-com";
                            return refined;
                        }

                        // Pure Shell COM geometric center fallback:
                        // IFolderView::GetItemPosition delegates to LVM_GETITEMPOSITION, which returns
                        // the upper-left corner of the icon glyph in SysListView32 icon view.
                        int iconPx = iconSize > 0 ? (int)Math.Round(iconSize * dpiScale) : (int)Math.Round(48 * dpiScale);
                        if (iconPx > tileWidth && iconSize > 0 && iconSize <= tileWidth)
                        {
                            iconPx = iconSize;
                        }
                        if (iconPx < 24) iconPx = (int)Math.Round(48 * dpiScale);

                        int estHeight = Math.Min(tileHeight, iconPx + (int)Math.Round(34 * dpiScale));
                        if (estHeight < iconPx) estHeight = tileHeight;

                        int centerX = screenTopLeft.X + (iconPx / 2);
                        int centerY = screenTopLeft.Y + (estHeight / 2);

                        // Guard against tiny or absurd sizes
                        if (tileWidth < 32) tileWidth = (int)Math.Round(84 * dpiScale);
                        if (tileHeight < 32) tileHeight = (int)Math.Round(96 * dpiScale);

                        DesktopHit hit = new DesktopHit();
                        hit.Source = "shell-com";
                        hit.X = centerX;
                        hit.Y = centerY;
                        hit.Width = tileWidth;
                        hit.Height = tileHeight;
                        return hit;
                    }
                    finally
                    {
                        if (pidl != IntPtr.Zero)
                        {
                            Marshal.FreeCoTaskMem(pidl);
                        }
                    }
                }
            }
            catch
            {
                return null;
            }
            finally
            {
                if (strretPtr != IntPtr.Zero)
                {
                    Marshal.FreeCoTaskMem(strretPtr);
                }
                SafeReleaseCom(folderObj);
                SafeReleaseCom(shellView);
                SafeReleaseCom(browserObj);
                SafeReleaseCom(dispObj);
                SafeReleaseCom(shellWindowsObj);
            }

            return null;
        }

        private static bool PathsMatch(string itemPath, string targetNormalized)
        {
            string trimmedItem = TrimTrailingSeparators(itemPath);
            if (string.Equals(trimmedItem, targetNormalized, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
            try
            {
                string normItem = NormalizeTargetPath(trimmedItem);
                return string.Equals(normItem, targetNormalized, StringComparison.OrdinalIgnoreCase);
            }
            catch
            {
                return false;
            }
        }

        private static IntPtr ResolveDesktopListViewHwnd(IntPtr shellViewHwnd)
        {
            if (shellViewHwnd != IntPtr.Zero)
            {
                IntPtr lv = FindWindowExW(shellViewHwnd, IntPtr.Zero, "SysListView32", "FolderView");
                if (lv != IntPtr.Zero) return lv;
                lv = FindWindowExW(shellViewHwnd, IntPtr.Zero, "SysListView32", null);
                if (lv != IntPtr.Zero) return lv;
            }

            IntPtr progman = FindWindowW("Progman", null);
            if (progman != IntPtr.Zero)
            {
                IntPtr defView = FindWindowExW(progman, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (defView != IntPtr.Zero)
                {
                    IntPtr lv = FindWindowExW(defView, IntPtr.Zero, "SysListView32", "FolderView");
                    if (lv != IntPtr.Zero) return lv;
                    lv = FindWindowExW(defView, IntPtr.Zero, "SysListView32", null);
                    if (lv != IntPtr.Zero) return lv;
                }
            }

            IntPtr foundLv = IntPtr.Zero;
            EnumWindows(delegate (IntPtr hWnd, IntPtr lParam)
            {
                IntPtr defView = FindWindowExW(hWnd, IntPtr.Zero, "SHELLDLL_DefView", null);
                if (defView != IntPtr.Zero)
                {
                    IntPtr lv = FindWindowExW(defView, IntPtr.Zero, "SysListView32", "FolderView");
                    if (lv == IntPtr.Zero)
                    {
                        lv = FindWindowExW(defView, IntPtr.Zero, "SysListView32", null);
                    }
                    if (lv != IntPtr.Zero)
                    {
                        foundLv = lv;
                        return false;
                    }
                }
                return true;
            }, IntPtr.Zero);

            return foundLv;
        }

        private static void EstimateDesktopTileMetrics(
            IFolderView folderView,
            IFolderView2 folderView2,
            IntPtr listViewHwnd,
            out int width,
            out int height,
            out int iconSize,
            out double dpiScale)
        {
            width = 0;
            height = 0;
            iconSize = 0;

            uint dpi = 96;
            if (listViewHwnd != IntPtr.Zero)
            {
                try
                {
                    uint winDpi = GetDpiForWindow(listViewHwnd);
                    if (winDpi >= 72 && winDpi <= 480)
                    {
                        dpi = winDpi;
                    }
                }
                catch
                {
                    // Older Windows fallback
                }
            }

            dpiScale = dpi / 96.0;

            if (folderView2 != null)
            {
                try
                {
                    int viewMode;
                    int imgSize;
                    if (folderView2.GetViewModeAndIconSize(out viewMode, out imgSize) == 0 && imgSize > 0)
                    {
                        iconSize = imgSize;
                    }
                }
                catch
                {
                    // Ignore
                }
            }

            // Try LVM_GETITEMSPACING (works cross-process with zero memory injection)
            if (listViewHwnd != IntPtr.Zero)
            {
                try
                {
                    IntPtr res = SendMessageW(listViewHwnd, LVM_GETITEMSPACING, IntPtr.Zero, IntPtr.Zero);
                    long packed = res.ToInt64();
                    int cx = (int)(packed & 0xFFFF);
                    int cy = (int)((packed >> 16) & 0xFFFF);
                    if (cx >= 32 && cx <= 512 && cy >= 32 && cy <= 512)
                    {
                        width = cx;
                        height = cy;
                    }
                }
                catch
                {
                    // Ignore
                }
            }

            // Try IFolderView::GetSpacing
            if ((width <= 0 || height <= 0) && folderView != null)
            {
                try
                {
                    POINT sp = new POINT();
                    if (folderView.GetSpacing(ref sp) == 0 && sp.X >= 32 && sp.Y >= 32)
                    {
                        width = sp.X;
                        height = sp.Y;
                    }
                }
                catch
                {
                    // Ignore
                }
            }

            // Fallback based on iconSize or DPI-scaled default 84x96
            double scale = dpiScale;
            if (width <= 0 || height <= 0)
            {
                if (iconSize > 0)
                {
                    int scaledIcon = (int)Math.Round(iconSize * scale);
                    width = Math.Max(scaledIcon + (int)Math.Round(28 * scale), (int)Math.Round(84 * scale));
                    height = Math.Max(scaledIcon + (int)Math.Round(42 * scale), (int)Math.Round(96 * scale));
                }
                else
                {
                    width = (int)Math.Round(84 * scale);
                    height = (int)Math.Round(96 * scale);
                }
            }
        }

        private static DesktopHit TryRefineShellComHitWithUia(
            IntPtr listViewHwnd,
            POINT anchorTopLeft,
            string displayName,
            string fileName,
            int cellWidth,
            int cellHeight)
        {
            if (listViewHwnd == IntPtr.Zero)
            {
                return null;
            }

            DesktopHit refined = null;
            Thread worker = new Thread(delegate ()
            {
                try
                {
                    AutomationElement container = AutomationElement.FromHandle(listViewHwnd);
                    if (container == null)
                    {
                        return;
                    }

                    Condition itemCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem);
                    AutomationElementCollection items = container.FindAll(TreeScope.Children, itemCond);
                    if (items == null || items.Count == 0)
                    {
                        return;
                    }

                    string stem = Path.GetFileNameWithoutExtension(fileName ?? string.Empty);
                    double maxDist = Math.Max(cellWidth, cellHeight) * 1.25;
                    if (maxDist < 96) maxDist = 96;

                    DesktopHit bestNamedHit = null;
                    double bestNamedScore = double.MaxValue;
                    DesktopHit bestPosHit = null;
                    double bestPosScore = double.MaxValue;

                    for (int i = 0; i < items.Count; i++)
                    {
                        AutomationElement el = items[i];
                        Rect rect;
                        string elName;
                        try
                        {
                            rect = el.Current.BoundingRectangle;
                            elName = el.Current.Name;
                        }
                        catch
                        {
                            continue;
                        }

                        if (rect.IsEmpty || double.IsInfinity(rect.Left) || double.IsInfinity(rect.Top) || rect.Width <= 0 || rect.Height <= 0)
                        {
                            continue;
                        }

                        // Anchor point (from GetItemPosition) lies inside or immediately at top of this item's BoundingRectangle
                        bool containsAnchor =
                            anchorTopLeft.X >= rect.Left - 24 &&
                            anchorTopLeft.X <= rect.Right + 24 &&
                            anchorTopLeft.Y >= rect.Top - 24 &&
                            anchorTopLeft.Y <= rect.Bottom + 24;

                        double dx = (rect.Left + rect.Width / 2.0) - (anchorTopLeft.X + Math.Min(cellWidth, rect.Width) * 0.35);
                        double dy = (rect.Top + rect.Height / 2.0) - (anchorTopLeft.Y + Math.Min(cellHeight, rect.Height) * 0.45);
                        double dist = Math.Sqrt(dx * dx + dy * dy);

                        if (!containsAnchor && dist > maxDist)
                        {
                            continue;
                        }

                        bool nameMatches =
                            (!string.IsNullOrEmpty(displayName) && string.Equals(elName, displayName, StringComparison.OrdinalIgnoreCase)) ||
                            (!string.IsNullOrEmpty(fileName) && string.Equals(elName, fileName, StringComparison.OrdinalIgnoreCase)) ||
                            (!string.IsNullOrEmpty(stem) && string.Equals(elName, stem, StringComparison.OrdinalIgnoreCase));

                        DesktopHit candidate = new DesktopHit();
                        candidate.Source = "shell-com";
                        candidate.X = (int)Math.Round(rect.Left + rect.Width / 2.0);
                        candidate.Y = (int)Math.Round(rect.Top + rect.Height / 2.0);
                        candidate.Width = (int)Math.Round(rect.Width);
                        candidate.Height = (int)Math.Round(rect.Height);

                        if (nameMatches && dist < bestNamedScore)
                        {
                            bestNamedScore = dist;
                            bestNamedHit = candidate;
                        }
                        else if (containsAnchor && dist < bestPosScore)
                        {
                            bestPosScore = dist;
                            bestPosHit = candidate;
                        }
                    }

                    refined = bestNamedHit ?? bestPosHit;
                }
                catch
                {
                    refined = null;
                }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();

            if (!worker.Join(450))
            {
                return null;
            }
            return refined;
        }

        private static DesktopHit TryLocateViaUiAutomation(string fileName)
        {
            if (string.IsNullOrEmpty(fileName))
            {
                return null;
            }

            DesktopHit result = null;
            Thread worker = new Thread(delegate ()
            {
                try
                {
                    result = LocateViaUiAutomationCore(fileName);
                }
                catch
                {
                    result = null;
                }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();

            if (!worker.Join(1800))
            {
                return null;
            }
            return result;
        }

        private static DesktopHit LocateViaUiAutomationCore(string fileName)
        {
            IntPtr lvHwnd = ResolveDesktopListViewHwnd(IntPtr.Zero);
            AutomationElement container = null;

            if (lvHwnd != IntPtr.Zero)
            {
                container = AutomationElement.FromHandle(lvHwnd);
            }

            if (container == null)
            {
                Condition lvCond = new PropertyCondition(AutomationElement.ClassNameProperty, "SysListView32");
                container = AutomationElement.RootElement.FindFirst(TreeScope.Descendants, lvCond);
            }

            if (container == null)
            {
                return null;
            }

            Condition itemCond = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.ListItem);
            AutomationElementCollection items = container.FindAll(TreeScope.Children, itemCond);
            if (items == null || items.Count == 0)
            {
                return null;
            }

            string stem = Path.GetFileNameWithoutExtension(fileName);
            AutomationElement stemMatch = null;

            for (int i = 0; i < items.Count; i++)
            {
                AutomationElement el = items[i];
                string elName;
                try
                {
                    elName = el.Current.Name;
                }
                catch
                {
                    continue;
                }

                if (string.IsNullOrEmpty(elName))
                {
                    continue;
                }

                if (string.Equals(elName, fileName, StringComparison.OrdinalIgnoreCase))
                {
                    DesktopHit exactHit = HitFromAutomationElement(el);
                    if (exactHit != null)
                    {
                        return exactHit;
                    }
                }
                else if (stemMatch == null &&
                         !string.IsNullOrEmpty(stem) &&
                         string.Equals(elName, stem, StringComparison.OrdinalIgnoreCase))
                {
                    stemMatch = el;
                }
            }

            if (stemMatch != null)
            {
                return HitFromAutomationElement(stemMatch);
            }

            return null;
        }

        private static DesktopHit HitFromAutomationElement(AutomationElement el)
        {
            try
            {
                Rect rect = el.Current.BoundingRectangle;
                if (rect.IsEmpty || double.IsInfinity(rect.Left) || double.IsInfinity(rect.Top) || rect.Width <= 0 || rect.Height <= 0)
                {
                    return null;
                }

                DesktopHit hit = new DesktopHit();
                hit.Source = "uia";
                hit.X = (int)Math.Round(rect.Left + rect.Width / 2.0);
                hit.Y = (int)Math.Round(rect.Top + rect.Height / 2.0);
                hit.Width = (int)Math.Round(rect.Width);
                hit.Height = (int)Math.Round(rect.Height);
                return hit;
            }
            catch
            {
                return null;
            }
        }

        private static string ExtractIconBase64(string fullPath, bool isDirectory, bool exists)
        {
            Bitmap bmp = null;
            try
            {
                bmp = TryExtractViaSystemImageList(fullPath, isDirectory, exists);
                if (bmp == null)
                {
                    bmp = TryExtractViaShGetFileInfoLarge(fullPath, isDirectory, exists);
                }
                if (bmp == null && !isDirectory && exists)
                {
                    using (Icon assoc = Icon.ExtractAssociatedIcon(fullPath))
                    {
                        if (assoc != null)
                        {
                            bmp = assoc.ToBitmap();
                        }
                    }
                }

                if (bmp == null)
                {
                    return string.Empty;
                }

                using (MemoryStream ms = new MemoryStream())
                {
                    bmp.Save(ms, ImageFormat.Png);
                    return "data:image/png;base64," + Convert.ToBase64String(ms.ToArray());
                }
            }
            catch
            {
                return string.Empty;
            }
            finally
            {
                if (bmp != null)
                {
                    bmp.Dispose();
                }
            }
        }

        private static Bitmap TryExtractViaSystemImageList(string fullPath, bool isDirectory, bool exists)
        {
            SHFILEINFO shfi = new SHFILEINFO();
            uint attrs = isDirectory ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
            uint flags = SHGFI_SYSICONINDEX | (exists ? 0u : SHGFI_USEFILEATTRIBUTES);

            IntPtr res = SHGetFileInfoW(fullPath, attrs, ref shfi, (uint)Marshal.SizeOf(typeof(SHFILEINFO)), flags);
            if (res == IntPtr.Zero)
            {
                return null;
            }

            int iconIndex = shfi.iIcon;

            // Try SHIL_JUMBO (256x256) first; detect if Windows placed a tiny legacy 32/48px icon in top-left corner
            Bitmap jumbo = GetBitmapFromImageList(SHIL_JUMBO, iconIndex);
            if (jumbo != null)
            {
                int maxX;
                int maxY;
                MeasureNonTransparentBounds(jumbo, out maxX, out maxY);
                if (maxX > 68 || maxY > 68)
                {
                    // Genuine high-resolution icon; resize smoothly to 128x128 for crisp display & compact payload
                    Bitmap resized = ResizeBitmapHighQuality(jumbo, 128, 128);
                    jumbo.Dispose();
                    return resized;
                }
                // Otherwise it's a small icon sitting in top-left of 256x256; prefer SHIL_EXTRALARGE (48x48)
                Bitmap xl = GetBitmapFromImageList(SHIL_EXTRALARGE, iconIndex);
                if (xl != null)
                {
                    jumbo.Dispose();
                    return xl;
                }
                // If XL failed, crop the populated top-left region of jumbo
                int cropSide = Math.Max(48, Math.Max(maxX + 2, maxY + 2));
                cropSide = Math.Min(cropSide, Math.Min(jumbo.Width, jumbo.Height));
                Bitmap cropped = CropBitmap(jumbo, cropSide, cropSide);
                jumbo.Dispose();
                return cropped;
            }

            return GetBitmapFromImageList(SHIL_EXTRALARGE, iconIndex);
        }

        private static Bitmap GetBitmapFromImageList(int shilSize, int iconIndex)
        {
            IImageList imageList = null;
            IntPtr hIcon = IntPtr.Zero;
            try
            {
                Guid iid = IID_IImageList;
                int hr = SHGetImageList(shilSize, ref iid, out imageList);
                if (hr != 0 || imageList == null)
                {
                    return null;
                }

                hr = imageList.GetIcon(iconIndex, ILD_TRANSPARENT, out hIcon);
                if (hr != 0 || hIcon == IntPtr.Zero)
                {
                    return null;
                }

                return ConvertHIconToArgbBitmap(hIcon);
            }
            catch
            {
                return null;
            }
            finally
            {
                if (hIcon != IntPtr.Zero)
                {
                    DestroyIcon(hIcon);
                }
                SafeReleaseCom(imageList);
            }
        }

        private static Bitmap TryExtractViaShGetFileInfoLarge(string fullPath, bool isDirectory, bool exists)
        {
            SHFILEINFO shfi = new SHFILEINFO();
            uint attrs = isDirectory ? FILE_ATTRIBUTE_DIRECTORY : FILE_ATTRIBUTE_NORMAL;
            uint flags = SHGFI_ICON | SHGFI_LARGEICON | (exists ? 0u : SHGFI_USEFILEATTRIBUTES);

            IntPtr res = SHGetFileInfoW(fullPath, attrs, ref shfi, (uint)Marshal.SizeOf(typeof(SHFILEINFO)), flags);
            if (res == IntPtr.Zero || shfi.hIcon == IntPtr.Zero)
            {
                return null;
            }

            try
            {
                return ConvertHIconToArgbBitmap(shfi.hIcon);
            }
            finally
            {
                DestroyIcon(shfi.hIcon);
            }
        }

        private static Bitmap ConvertHIconToArgbBitmap(IntPtr hIcon)
        {
            // Extract via GetIconInfo + 32bpp ARGB Bitmap so full alpha channel is preserved cleanly
            ICONINFO iconInfo;
            if (GetIconInfo(hIcon, out iconInfo))
            {
                try
                {
                    if (iconInfo.hbmColor != IntPtr.Zero)
                    {
                        BITMAP bm;
                        if (GetObjectBitmap(iconInfo.hbmColor, Marshal.SizeOf(typeof(BITMAP)), out bm) != 0 &&
                            bm.bmWidth > 0 && bm.bmHeight > 0 && bm.bmBitsPixel == 32)
                        {
                            int w = bm.bmWidth;
                            int h = bm.bmHeight;
                            BitmapData data = null;
                            Bitmap argb = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                            try
                            {
                                BITMAPINFO bmi = new BITMAPINFO();
                                bmi.bmiHeader.biSize = (uint)Marshal.SizeOf(typeof(BITMAPINFOHEADER));
                                bmi.bmiHeader.biWidth = w;
                                bmi.bmiHeader.biHeight = -h; // top-down
                                bmi.bmiHeader.biPlanes = 1;
                                bmi.bmiHeader.biBitCount = 32;
                                bmi.bmiHeader.biCompression = 0; // BI_RGB

                                byte[] pixels = new byte[w * h * 4];
                                IntPtr hdc = GetDC(IntPtr.Zero);
                                try
                                {
                                    int lines = GetDIBits(hdc, iconInfo.hbmColor, 0, (uint)h, pixels, ref bmi, 0);
                                    if (lines == h)
                                    {
                                        bool hasAnyAlpha = false;
                                        for (int idx = 3; idx < pixels.Length; idx += 4)
                                        {
                                            if (pixels[idx] != 0)
                                            {
                                                hasAnyAlpha = true;
                                                break;
                                            }
                                        }

                                        if (hasAnyAlpha)
                                        {
                                            data = argb.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
                                            try
                                            {
                                                for (int row = 0; row < h; row++)
                                                {
                                                    IntPtr dst = new IntPtr(data.Scan0.ToInt64() + (long)row * data.Stride);
                                                    Marshal.Copy(pixels, row * w * 4, dst, w * 4);
                                                }
                                            }
                                            finally
                                            {
                                                argb.UnlockBits(data);
                                            }
                                            return argb;
                                        }
                                    }
                                }
                                finally
                                {
                                    if (hdc != IntPtr.Zero)
                                    {
                                        ReleaseDC(IntPtr.Zero, hdc);
                                    }
                                }
                            }
                            catch
                            {
                                // Fall through to standard Icon.ToBitmap()
                            }
                            argb.Dispose();
                        }
                    }
                }
                finally
                {
                    if (iconInfo.hbmColor != IntPtr.Zero) DeleteObject(iconInfo.hbmColor);
                    if (iconInfo.hbmMask != IntPtr.Zero) DeleteObject(iconInfo.hbmMask);
                }
            }

            using (Icon icon = Icon.FromHandle(hIcon))
            {
                return icon.ToBitmap();
            }
        }

        private static void MeasureNonTransparentBounds(Bitmap bmp, out int maxX, out int maxY)
        {
            maxX = 0;
            maxY = 0;
            BitmapData data = bmp.LockBits(new Rectangle(0, 0, bmp.Width, bmp.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                int w = bmp.Width;
                int h = bmp.Height;
                int stride = data.Stride;
                byte[] rowBuf = new byte[stride];
                for (int y = 0; y < h; y++)
                {
                    IntPtr rowPtr = new IntPtr(data.Scan0.ToInt64() + (long)y * stride);
                    Marshal.Copy(rowPtr, rowBuf, 0, stride);
                    for (int x = 0; x < w; x++)
                    {
                        byte a = rowBuf[x * 4 + 3];
                        if (a > 8)
                        {
                            if (x > maxX) maxX = x;
                            if (y > maxY) maxY = y;
                        }
                    }
                }
            }
            finally
            {
                bmp.UnlockBits(data);
            }
        }

        private static Bitmap ResizeBitmapHighQuality(Bitmap src, int targetW, int targetH)
        {
            Bitmap dst = new Bitmap(targetW, targetH, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(dst))
            {
                g.CompositingMode = CompositingMode.SourceCopy;
                g.CompositingQuality = CompositingQuality.HighQuality;
                g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.SmoothingMode = SmoothingMode.HighQuality;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                g.DrawImage(src, 0, 0, targetW, targetH);
            }
            return dst;
        }

        private static Bitmap CropBitmap(Bitmap src, int w, int h)
        {
            Bitmap dst = new Bitmap(w, h, PixelFormat.Format32bppArgb);
            using (Graphics g = Graphics.FromImage(dst))
            {
                g.CompositingMode = CompositingMode.SourceCopy;
                g.DrawImage(src, new Rectangle(0, 0, w, h), new Rectangle(0, 0, w, h), GraphicsUnit.Pixel);
            }
            return dst;
        }

        private static string BuildLocateJson(
            bool found,
            bool isDesktopIcon,
            string source,
            int x,
            int y,
            int width,
            int height,
            string fileName,
            string fullPath,
            bool isDirectory,
            string iconBase64)
        {
            StringBuilder sb = new StringBuilder(512);
            sb.Append('{');
            sb.Append("\"found\":").Append(found ? "true" : "false").Append(',');
            sb.Append("\"isDesktopIcon\":").Append(isDesktopIcon ? "true" : "false").Append(',');
            sb.Append("\"source\":").Append(JsonString(source)).Append(',');
            sb.Append("\"x\":").Append(x.ToString(CultureInfo.InvariantCulture)).Append(',');
            sb.Append("\"y\":").Append(y.ToString(CultureInfo.InvariantCulture)).Append(',');
            sb.Append("\"width\":").Append(width.ToString(CultureInfo.InvariantCulture)).Append(',');
            sb.Append("\"height\":").Append(height.ToString(CultureInfo.InvariantCulture)).Append(',');
            sb.Append("\"fileName\":").Append(JsonString(fileName)).Append(',');
            sb.Append("\"fullPath\":").Append(JsonString(fullPath)).Append(',');
            sb.Append("\"isDirectory\":").Append(isDirectory ? "true" : "false").Append(',');
            sb.Append("\"iconBase64\":").Append(JsonString(iconBase64 ?? string.Empty));
            sb.Append('}');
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

        private static void SafeReleaseCom(object obj)
        {
            if (obj != null && Marshal.IsComObject(obj))
            {
                try
                {
                    Marshal.ReleaseComObject(obj);
                }
                catch
                {
                    // Ignore
                }
            }
        }

        #region Win32 Structs & PInvoke

        [StructLayout(LayoutKind.Sequential)]
        private struct POINT
        {
            public int X;
            public int Y;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct SHFILEINFO
        {
            public IntPtr hIcon;
            public int iIcon;
            public uint dwAttributes;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            public string szDisplayName;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 80)]
            public string szTypeName;
        }

        // Default packing (8-byte alignment) matches _WIN64 SHFILEOPSTRUCTW in shellapi.h
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct SHFILEOPSTRUCTW
        {
            public IntPtr hwnd;
            public uint wFunc;
            public IntPtr pFrom;
            public IntPtr pTo;
            public ushort fFlags;
            [MarshalAs(UnmanagedType.Bool)]
            public bool fAnyOperationsAborted;
            public IntPtr hNameMappings;
            public IntPtr lpszProgressTitle;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ICONINFO
        {
            [MarshalAs(UnmanagedType.Bool)]
            public bool fIcon;
            public int xHotspot;
            public int yHotspot;
            public IntPtr hbmMask;
            public IntPtr hbmColor;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BITMAP
        {
            public int bmType;
            public int bmWidth;
            public int bmHeight;
            public int bmWidthBytes;
            public ushort bmPlanes;
            public ushort bmBitsPixel;
            public IntPtr bmBits;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BITMAPINFOHEADER
        {
            public uint biSize;
            public int biWidth;
            public int biHeight;
            public ushort biPlanes;
            public ushort biBitCount;
            public uint biCompression;
            public uint biSizeImage;
            public int biXPelsPerMeter;
            public int biYPelsPerMeter;
            public uint biClrUsed;
            public uint biClrImportant;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct BITMAPINFO
        {
            public BITMAPINFOHEADER bmiHeader;
            public uint bmiColors;
        }

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr hWnd);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetCursorPos(out POINT lpPoint);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool ClientToScreen(IntPtr hWnd, ref POINT lpPoint);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowW(string lpClassName, string lpWindowName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr FindWindowExW(IntPtr hWndParent, IntPtr hWndChildAfter, string lpszClass, string lpszWindow);

        [DllImport("user32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr SendMessageW(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetIconInfo(IntPtr hIcon, out ICONINFO piconinfo);

        [DllImport("user32.dll")]
        private static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll", EntryPoint = "GetObjectW")]
        private static extern int GetObjectBitmap(IntPtr hObject, int cbBuffer, out BITMAP lpvObject);

        [DllImport("gdi32.dll")]
        private static extern int GetDIBits(IntPtr hdc, IntPtr hbm, uint start, uint cLines, [Out] byte[] lpvBits, ref BITMAPINFO lpbmi, uint usage);

        [DllImport("gdi32.dll")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DeleteObject(IntPtr hObject);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern uint GetLongPathNameW(string lpszShortPath, StringBuilder lpszLongPath, uint cchBuffer);

        [DllImport("shell32.dll")]
        private static extern int SHGetKnownFolderPath(ref Guid rfid, uint dwFlags, IntPtr hToken, out IntPtr ppszPath);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern IntPtr SHGetFileInfoW(string pszPath, uint dwFileAttributes, ref SHFILEINFO psfi, uint cbSizeFileInfo, uint uFlags);

        [DllImport("shell32.dll", EntryPoint = "#727")]
        private static extern int SHGetImageList(int iImageList, ref Guid riid, out IImageList ppv);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern int SHFileOperationW(ref SHFILEOPSTRUCTW lpFileOp);

        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
        private static extern int StrRetToBufW(IntPtr pstr, IntPtr pidl, StringBuilder pszBuf, uint cchBuf);

        #endregion

        #region Shell COM Interfaces

        [ComImport]
        [Guid("85CB6900-4D95-11CF-960C-0080C520EE70")]
        [InterfaceType(ComInterfaceType.InterfaceIsDual)]
        private interface IShellWindows
        {
            int Count { get; }

            [return: MarshalAs(UnmanagedType.IDispatch)]
            object Item([In, Optional] object index);

            [return: MarshalAs(UnmanagedType.IUnknown)]
            object _NewEnum();

            void Register([In, MarshalAs(UnmanagedType.IDispatch)] object pid, [In] int hwnd, [In] int swClass, out int plCookie);

            void RegisterPending([In] int lThreadId, [In] ref object pvarloc, [In] ref object pvarlocRoot, [In] int swClass, out int plCookie);

            void Revoke([In] int lCookie);

            void OnNavigate([In] int lCookie, [In] ref object pvarloc);

            void OnActivated([In] int lCookie, [In, MarshalAs(UnmanagedType.VariantBool)] bool fActive);

            [return: MarshalAs(UnmanagedType.IDispatch)]
            object FindWindowSW([In] ref object pvarloc, [In] ref object pvarlocRoot, [In] int swClass, out int pHWND, [In] int swfwOptions);

            void OnCreated([In] int lCookie, [In, MarshalAs(UnmanagedType.IUnknown)] object punk);

            void ProcessAttachDetach([In, MarshalAs(UnmanagedType.VariantBool)] bool fAttach);
        }

        [ComImport]
        [Guid("6D5140C1-7436-11CE-8034-00AA006009FA")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IServiceProvider
        {
            [PreserveSig]
            int QueryService(ref Guid guidService, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppvObject);
        }

        [ComImport]
        [Guid("000214E2-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellBrowser
        {
            [PreserveSig]
            int GetWindow(out IntPtr phwnd);
            [PreserveSig]
            int ContextSensitiveHelp([MarshalAs(UnmanagedType.Bool)] bool fEnterMode);
            [PreserveSig]
            int InsertMenusSB(IntPtr hmenuShared, IntPtr lpMenuWidths);
            [PreserveSig]
            int SetMenuSB(IntPtr hmenuShared, IntPtr holemenuRes, IntPtr hwndActiveObject);
            [PreserveSig]
            int RemoveMenusSB(IntPtr hmenuShared);
            [PreserveSig]
            int SetStatusTextSB([MarshalAs(UnmanagedType.LPWStr)] string pszStatusText);
            [PreserveSig]
            int EnableModelessSB([MarshalAs(UnmanagedType.Bool)] bool fEnable);
            [PreserveSig]
            int TranslateAcceleratorSB(IntPtr pmsg, ushort wID);
            [PreserveSig]
            int BrowseObject(IntPtr pidl, uint wFlags);
            [PreserveSig]
            int GetViewStateStream(uint grfMode, out IntPtr ppStrm);
            [PreserveSig]
            int GetControlWindow(uint id, out IntPtr phwnd);
            [PreserveSig]
            int SendControlMsg(uint id, uint uMsg, IntPtr wParam, IntPtr lParam, out IntPtr pret);
            [PreserveSig]
            int QueryActiveShellView([MarshalAs(UnmanagedType.Interface)] out IShellView ppshv);
        }

        [ComImport]
        [Guid("000214E3-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellView
        {
            [PreserveSig]
            int GetWindow(out IntPtr phwnd);
            [PreserveSig]
            int ContextSensitiveHelp([MarshalAs(UnmanagedType.Bool)] bool fEnterMode);
        }

        [ComImport]
        [Guid("CDE725B0-CCC9-4519-917E-325D72FAB4CE")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IFolderView
        {
            [PreserveSig]
            int GetCurrentViewMode(out uint pViewMode);
            [PreserveSig]
            int SetCurrentViewMode(uint ViewMode);
            [PreserveSig]
            int GetFolder(ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
            [PreserveSig]
            int Item(int iItemIndex, out IntPtr ppidl);
            [PreserveSig]
            int ItemCount(uint uFlags, out int pcItems);
            [PreserveSig]
            int Items(uint uFlags, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
            [PreserveSig]
            int GetSelectionMarkedItem(out int piItem);
            [PreserveSig]
            int GetFocusedItem(out int piItem);
            [PreserveSig]
            int GetItemPosition(IntPtr pidl, out POINT ppt);
            [PreserveSig]
            int GetSpacing(ref POINT ppt);
            [PreserveSig]
            int GetDefaultSpacing(out POINT ppt);
            [PreserveSig]
            int GetAutoArrange();
            [PreserveSig]
            int SelectItem(int iItem, uint dwFlags);
            [PreserveSig]
            int SelectAndPositionItems(uint cidl, IntPtr apidl, IntPtr apt, uint dwFlags);
        }

        [ComImport]
        [Guid("1AF3A467-214F-4298-908E-06B03E0B39F9")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IFolderView2
        {
            // IFolderView methods (slots 0..13)
            [PreserveSig]
            int GetCurrentViewMode(out uint pViewMode);
            [PreserveSig]
            int SetCurrentViewMode(uint ViewMode);
            [PreserveSig]
            int GetFolder(ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
            [PreserveSig]
            int Item(int iItemIndex, out IntPtr ppidl);
            [PreserveSig]
            int ItemCount(uint uFlags, out int pcItems);
            [PreserveSig]
            int Items(uint uFlags, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
            [PreserveSig]
            int GetSelectionMarkedItem(out int piItem);
            [PreserveSig]
            int GetFocusedItem(out int piItem);
            [PreserveSig]
            int GetItemPosition(IntPtr pidl, out POINT ppt);
            [PreserveSig]
            int GetSpacing(ref POINT ppt);
            [PreserveSig]
            int GetDefaultSpacing(out POINT ppt);
            [PreserveSig]
            int GetAutoArrange();
            [PreserveSig]
            int SelectItem(int iItem, uint dwFlags);
            [PreserveSig]
            int SelectAndPositionItems(uint cidl, IntPtr apidl, IntPtr apt, uint dwFlags);

            // IFolderView2 methods (slots 14..33)
            [PreserveSig]
            int SetGroupBy(IntPtr key, [MarshalAs(UnmanagedType.Bool)] bool fAscending);
            [PreserveSig]
            int GetGroupBy(IntPtr pkey, [MarshalAs(UnmanagedType.Bool)] out bool pfAscending);
            [PreserveSig]
            int SetViewProperty(IntPtr pidl, IntPtr propkey, IntPtr propvar);
            [PreserveSig]
            int GetViewProperty(IntPtr pidl, IntPtr propkey, IntPtr ppropvar);
            [PreserveSig]
            int SetTileViewProperties(IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string pszPropList);
            [PreserveSig]
            int SetExtendedTileViewProperties(IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string pszPropList);
            [PreserveSig]
            int SetText(int iType, [MarshalAs(UnmanagedType.LPWStr)] string pwszText);
            [PreserveSig]
            int SetCurrentFolderFlags(uint dwMask, uint dwFlags);
            [PreserveSig]
            int GetCurrentFolderFlags(out uint pdwFlags);
            [PreserveSig]
            int GetSortColumnCount(out int pcColumns);
            [PreserveSig]
            int SetSortColumns(IntPtr rgSortColumns, int cColumns);
            [PreserveSig]
            int GetSortColumns(IntPtr rgSortColumns, int cColumns);
            [PreserveSig]
            int GetItem(int iItem, ref Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);
            [PreserveSig]
            int GetVisibleItem(int iStart, [MarshalAs(UnmanagedType.Bool)] bool fPrevious, out int piItem);
            [PreserveSig]
            int GetSelectedItem(int iStart, out int piItem);
            [PreserveSig]
            int GetSelection([MarshalAs(UnmanagedType.Bool)] bool fNoneImpliesFolder, out IntPtr ppsia);
            [PreserveSig]
            int GetSelectionState(IntPtr pidl, out uint pdwFlags);
            [PreserveSig]
            int InvokeVerbOnSelection([MarshalAs(UnmanagedType.LPWStr)] string pszVerb);
            [PreserveSig]
            int SetViewModeAndIconSize(int uViewMode, int iImageSize);
            [PreserveSig]
            int GetViewModeAndIconSize(out int puViewMode, out int piImageSize);
        }

        [ComImport]
        [Guid("000214E6-0000-0000-C000-000000000046")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellFolder
        {
            [PreserveSig]
            int ParseDisplayName(IntPtr hwnd, IntPtr pbc, [MarshalAs(UnmanagedType.LPWStr)] string pszDisplayName, ref uint pchEaten, out IntPtr ppidl, ref uint pdwAttributes);
            [PreserveSig]
            int EnumObjects(IntPtr hwnd, uint grfFlags, out IntPtr ppenumIDList);
            [PreserveSig]
            int BindToObject(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
            [PreserveSig]
            int BindToStorage(IntPtr pidl, IntPtr pbc, ref Guid riid, out IntPtr ppv);
            [PreserveSig]
            int CompareIDs(IntPtr lParam, IntPtr pidl1, IntPtr pidl2);
            [PreserveSig]
            int CreateViewObject(IntPtr hwndOwner, ref Guid riid, out IntPtr ppv);
            [PreserveSig]
            int GetAttributesOf(uint cidl, IntPtr apidl, ref uint rgfInOut);
            [PreserveSig]
            int GetUIObjectOf(IntPtr hwndOwner, uint cidl, IntPtr apidl, ref Guid riid, IntPtr rgfReserved, out IntPtr ppv);
            [PreserveSig]
            int GetDisplayNameOf(IntPtr pidl, uint uFlags, IntPtr pName);
            [PreserveSig]
            int SetNameOf(IntPtr hwnd, IntPtr pidl, [MarshalAs(UnmanagedType.LPWStr)] string pszName, uint uFlags, out IntPtr ppidlOut);
        }

        [ComImport]
        [Guid("46EB5926-582E-4017-9FDF-E8998DAA0950")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IImageList
        {
            [PreserveSig]
            int Add(IntPtr hbmImage, IntPtr hbmMask, ref int pi);
            [PreserveSig]
            int ReplaceIcon(int i, IntPtr hicon, ref int pi);
            [PreserveSig]
            int SetOverlayImage(int iImage, int iOverlay);
            [PreserveSig]
            int Replace(int i, IntPtr hbmImage, IntPtr hbmMask);
            [PreserveSig]
            int AddMasked(IntPtr hbmImage, int crMask, ref int pi);
            [PreserveSig]
            int Draw(IntPtr pimldp);
            [PreserveSig]
            int Remove(int i);
            [PreserveSig]
            int GetIcon(int i, int flags, out IntPtr picon);
        }

        #endregion
    }
}
