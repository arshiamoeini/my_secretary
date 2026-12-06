// My Secretary — single-file Windows installer bootstrap (x64).
// Build: installer\build-exe.ps1 (uses the .NET Framework csc that ships with Windows;
// no SDK, no Visual Studio). The app tree rides inside as the embedded "APPZIP" resource.
//
// Runtime behaviour (double-click or CLI):
//   1. extract APPZIP -> --dest (default %LOCALAPPDATA%\My Secretary\app), overwriting app
//      files only — user data (product\office\data\contacts, cow\data, venvs) survives updates
//   2. ensure node.exe: system node -> winget -> direct node.exe download from nodejs.org
//      (bare Windows 10 PCs have no winget at all — that must not abort the install;
//      the app ships zero npm deps, so a single node.exe is a complete runtime)
//   3. run powershell -File <dest>\installer\setup.ps1 -InPlace -NodeExe <node> [flags from args]
//
// Flags:
//   --dest <dir>        install root            --cowagent <dir>  -> -CowAgentDir
//   --no-desktop        skip Desktop shortcut   --no-venv         -> -NoVenv
//   --no-auto-deps      don't winget-install missing Node/Python (default: yes)
//   --dry-run           -> -DryRun            --force-extract     (no-op, extract is always incremental)
//   --no-pause          don't wait for a key at the end

using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;

class Bootstrap
{
    static int Main(string[] argv)
    {
        string dest = null;
        string cowAgent = null;
        bool desktop = true, noVenv = false, autoDeps = true, dryRun = false, pause = true;

        for (int i = 0; i < argv.Length; i++)
        {
            string a = argv[i].ToLowerInvariant();
            if (a == "--dest" && i + 1 < argv.Length) dest = argv[++i];
            else if (a == "--cowagent" && i + 1 < argv.Length) cowAgent = argv[++i];
            else if (a == "--no-desktop") desktop = false;
            else if (a == "--no-venv") noVenv = true;
            else if (a == "--no-auto-deps") autoDeps = false;
            else if (a == "--dry-run") dryRun = true;
            else if (a == "--force-extract") { }
            else if (a == "--no-pause") pause = false;
            else { Console.WriteLine("unknown flag: " + argv[i]); }
        }
        if (string.IsNullOrEmpty(dest))
            dest = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "My Secretary", "app");

        int rc = 0;
        try
        {
            Console.WriteLine("My Secretary - installer (x64)");
            Extract(dest);
            string node = FindNode(autoDeps);
            if (node == null)
            {
                Console.WriteLine("[X] Node.js >= 20 not found and could not be installed automatically.");
                Console.WriteLine("    Install it (winget install -e --id OpenJS.NodeJS.LTS, or nodejs.org)");
                Console.WriteLine("    and run this installer again.");
                rc = 3;
            }
            else
            {
                rc = RunSetup(node, dest, cowAgent, desktop, noVenv, autoDeps, dryRun);
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine("[X] " + ex.Message);
            rc = 1;
        }
        if (pause)
        {
            Console.WriteLine();
            Console.WriteLine("Press Enter to close...");
            try { Console.ReadLine(); } catch { }
        }
        return rc;
    }

    static void Extract(string dest)
    {
        Assembly asm = Assembly.GetExecutingAssembly();
        Stream data = asm.GetManifestResourceStream("APPZIP");
        if (data == null) throw new Exception("installer has no embedded app (bad build)");
        int files = 0;
        using (data)
        using (ZipArchive zip = new ZipArchive(data, ZipArchiveMode.Read))
        {
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                if (entry.FullName.EndsWith("/")) continue;
                string target = Path.GetFullPath(Path.Combine(dest, entry.FullName.Replace('/', Path.DirectorySeparatorChar)));
                // zip-slip guard
                if (!target.StartsWith(Path.GetFullPath(dest) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                    throw new Exception("bad entry in package: " + entry.FullName);
                Directory.CreateDirectory(Path.GetDirectoryName(target));
                bool same = File.Exists(target) && SameSize(entry, target);
                if (same) continue; // keep unchanged files (mtime, speed on update)
                using (Stream src = entry.Open())
                using (FileStream dst = File.Create(target))
                    src.CopyTo(dst);
                files++;
            }
        }
        Console.WriteLine("[ok] app files -> " + dest + (files == 0 ? " (already up to date)" : " (" + files + " written/updated)"));
    }

    static bool SameSize(ZipArchiveEntry entry, string target)
    {
        try { return new FileInfo(target).Length == entry.Length; }
        catch { return false; }
    }

    static string FindNode(bool autoDeps)
    {
        // Test hooks (documented in README): force the fallback paths on a machine
        // that already has winget/node so the no-winget scenario stays regression-testable.
        bool ignoreSystem = Environment.GetEnvironmentVariable("MS_BOOTSTRAP_IGNORE_SYSTEM_NODE") == "1";
        bool skipWinget = Environment.GetEnvironmentVariable("MS_BOOTSTRAP_NO_WINGET") == "1";
        if (!ignoreSystem)
        {
            foreach (string cand in new string[] {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                @"C:\Program Files\nodejs\node.exe",
                BundledNodePath() })
                if (File.Exists(cand) && NodeOk(cand)) return cand;
            string onPath = Which("node.exe");
            if (onPath != null && NodeOk(onPath)) return onPath;
        }
        if (!autoDeps) return null;
        if (!skipWinget)
        {
            Console.WriteLine("[..] installing Node.js LTS via winget …");
            try
            {
                // A bare Windows 10 PC may have no winget at all (App Installer
                // missing) — Process.Start then throws Win32Exception "The system
                // cannot find the file specified". That is a normal fallback
                // trigger, not a fatal error.
                Run("winget", "install -e --id OpenJS.NodeJS.LTS --accept-source-agreements --accept-package-agreements");
            }
            catch (Exception)
            {
                Console.WriteLine("[..] winget is not available on this PC — falling back to a direct Node.js download");
            }
            string pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (File.Exists(pf) && NodeOk(pf)) return pf;
        }
        return DownloadNode();
    }

    static string BundledNodePath()
    {
        return Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "My Secretary", "tools", "node.exe");
    }

    static string DownloadNode()
    {
        string target = BundledNodePath();
        string url = "https://nodejs.org/dist/latest-v22.x/win-x64/node.exe";
        Console.WriteLine("[..] downloading Node.js 22 LTS (single node.exe, ~83 MB — the app has no npm deps) …");
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(target));
            // .NET Framework 4.x on old Win10 may default to TLS < 1.2, which nodejs.org rejects.
            ServicePointManager.SecurityProtocol =
                SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
            string tmp = target + ".download";
            using (WebClient wc = new WebClient())
                wc.DownloadFile(new Uri(url), tmp);
            if (File.Exists(target)) File.Delete(target);
            File.Move(tmp, target);
            if (NodeOk(target))
            {
                Console.WriteLine("[ok] node.exe -> " + target);
                return target;
            }
            Console.WriteLine("[X] downloaded node.exe failed the version check");
            return null;
        }
        catch (Exception ex)
        {
            Console.WriteLine("[X] Node.js download failed: " + ex.Message);
            Console.WriteLine("    This PC has no winget and the direct download did not complete.");
            Console.WriteLine("    Check the internet connection and rerun, or install Node.js >= 20 manually.");
            return null;
        }
    }

    static bool NodeOk(string exe)
    {
        try
        {
            string outp = Capture(exe, "--version").Trim();
            int major;
            if (outp.StartsWith("v")) outp = outp.Substring(1);
            int dot = outp.IndexOf('.');
            return dot > 0 && int.TryParse(outp.Substring(0, dot), out major) && major >= 20;
        }
        catch { return false; }
    }

    static int RunSetup(string node, string dest, string cowAgent, bool desktop, bool noVenv, bool autoDeps, bool dryRun)
    {
        string script = Path.Combine(dest, "installer", "setup.ps1");
        if (!File.Exists(script)) throw new Exception("setup.ps1 missing after extraction: " + script);
        string args = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" -InPlace";
        // setup.ps1 must use THIS node (a winget-less PC gets a per-user node.exe
        // under %LOCALAPPDATA%\My Secretary\tools, which is not on PATH).
        args += " -NodeExe \"" + node + "\"";
        if (desktop) args += " -Desktop";
        if (noVenv) args += " -NoVenv";
        if (autoDeps) args += " -AutoInstallDeps";
        if (dryRun) args += " -DryRun";
        if (!string.IsNullOrEmpty(cowAgent)) args += " -CowAgentDir \"" + cowAgent + "\"";
        Console.WriteLine("[..] running setup.ps1 …");
        return Run("powershell.exe", args);
    }

    // ---- tiny process helpers
    static string Which(string exeName)
    {
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string dir in path.Split(';'))
        {
            if (dir.Trim().Length == 0) continue;
            try
            {
                string full = Path.Combine(dir.Trim(), exeName);
                if (File.Exists(full)) return full;
            }
            catch { }
        }
        return null;
    }

    static int Run(string file, string args)
    {
        ProcessStartInfo psi = new ProcessStartInfo(file, args);
        psi.UseShellExecute = false;
        using (Process p = Process.Start(psi)) { p.WaitForExit(); return p.ExitCode; }
    }

    static string Capture(string file, string args)
    {
        ProcessStartInfo psi = new ProcessStartInfo(file, args);
        psi.UseShellExecute = false;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        using (Process p = Process.Start(psi))
        {
            string outp = p.StandardOutput.ReadToEnd();
            p.WaitForExit();
            return outp;
        }
    }
}
