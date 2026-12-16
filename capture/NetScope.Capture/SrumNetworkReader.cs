using System.Text;
using System.Diagnostics;
using Microsoft.Isam.Esent.Interop;

namespace NetScope.Capture;

/// <summary>
/// Reads the Windows SRUM NetworkUsage table through a read-only copy of
/// C:\Windows\System32\sru\SRUDB.dat (ESENT / ManagedEsent).
/// The reader never touches the live database files and cleans up its
/// temporary snapshot when it is done.
/// </summary>
internal static class SrumNetworkReader
{
    private const string NetworkUsageTable = "{973F5D5C-1D90-4944-BE8E-24B94231A174}";
    private const string IdMapTable = "SruDbIdMapTable";

    internal sealed class Result
    {
        public Dictionary<string, NetBucket> Buckets = new(StringComparer.Ordinal);
        public long Rows;
        public long Skipped;
        public long EarliestMinute;
        public long LatestMinute;
    }

    internal static Result Read()
    {
        var tmpDir = Path.Combine(Path.GetTempPath(), "NetScope",
            $"srum-net-{Environment.ProcessId}-{Environment.TickCount64}");
        try
        {
            Directory.CreateDirectory(tmpDir);
            CopySruStore(tmpDir);
            return ReadFromDirectory(tmpDir);
        }
        finally
        {
            try { Directory.Delete(tmpDir, true); } catch { /* ignore */ }
        }
    }

    private static void CopySruStore(string destDir)
    {
        var srcDir = Path.Combine(Environment.SystemDirectory, "sru");
        if (!Directory.Exists(srcDir)) throw new DirectoryNotFoundException("SRU 目录不存在: " + srcDir);
        bool dbCopied = false;
        bool dpsStopped = false;
        try
        {
            foreach (var src in Directory.GetFiles(srcDir))
            {
                var name = Path.GetFileName(src);
                if (!name.StartsWith("SRU", StringComparison.OrdinalIgnoreCase)) continue;
                var dst = Path.Combine(destDir, name);
                bool isDb = name.Equals("SRUDB.dat", StringComparison.OrdinalIgnoreCase);
                bool copied = TryCopyFile(src, dst);
                if (isDb && copied) dbCopied = true;
                // 非 .dat 文件（log/jfm/chk/jrs）尽力复制，失败可忽略。
            }

            if (!dbCopied)
            {
                // DPS 服务独占 SRUDB.dat 时复制会失败。临时停止 DPS（Windows SRUM 的写入方），
                // 复制完成后立即恢复——与人工探测时的做法一致。
                dpsStopped = TryStopDps();
                foreach (var src in Directory.GetFiles(srcDir))
                {
                    var name = Path.GetFileName(src);
                    if (!name.StartsWith("SRU", StringComparison.OrdinalIgnoreCase)) continue;
                    var dst = Path.Combine(destDir, name);
                    bool copied = TryCopyFile(src, dst);
                    if (name.Equals("SRUDB.dat", StringComparison.OrdinalIgnoreCase) && copied) dbCopied = true;
                }
            }

            if (!dbCopied) throw new IOException("复制 SRUDB.dat 失败");
        }
        finally
        {
            if (dpsStopped) TryStartDps();
        }
    }

    private static bool TryStopDps()
    {
        try
        {
            RunSc("stop DPS");
            for (int i = 0; i < 30; i++)
            {
                Thread.Sleep(200);
                var q = RunSc("query DPS");
                if (q.Contains("STOPPED", StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }
        catch
        {
            return false;
        }
    }

    private static void TryStartDps()
    {
        try { RunSc("start DPS"); }
        catch { /* best effort */ }
    }

    private static string RunSc(string args)
    {
        var psi = new ProcessStartInfo("sc.exe", args)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            CreateNoWindow = true,
        };
        using var p = Process.Start(psi);
        if (p == null) return "";
        string output = p.StandardOutput.ReadToEnd() + p.StandardError.ReadToEnd();
        p.WaitForExit(5000);
        return output;
    }

    private static bool TryCopyFile(string source, string dest)
    {
        const int retries = 3;
        for (int attempt = 0; attempt <= retries; attempt++)
        {
            try
            {
                using var src = new FileStream(source, FileMode.Open, FileAccess.Read,
                    FileShare.ReadWrite | FileShare.Delete);
                using var dst = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.Read);
                src.CopyTo(dst);
                return true;
            }
            catch (IOException)
            {
                if (attempt < retries) Thread.Sleep(200);
            }
            catch (UnauthorizedAccessException)
            {
                if (attempt < retries) Thread.Sleep(200);
            }
        }
        return false;
    }

    private static Result ReadFromDirectory(string dir)
    {
        var result = new Result();
        var dbFile = Path.Combine(dir, "SRUDB.dat");

        using var instance = new Instance("NetScopeSrumNet-" + Guid.NewGuid().ToString("N"));
        instance.Parameters.SystemDirectory = dir;
        instance.Parameters.TempDirectory = dir;
        instance.Parameters.LogFileDirectory = dir;
        instance.Parameters.BaseName = "SRU";
        instance.Parameters.LogFileSize = 64;
        instance.Parameters.CircularLog = true;
        instance.Parameters.MaxVerPages = 1024;
        instance.Init();

        using var session = new Session(instance);
        Api.JetAttachDatabase(session, dbFile, AttachDatabaseGrbit.ReadOnly);
        Api.JetOpenDatabase(session, dbFile, null, out var dbid, OpenDatabaseGrbit.ReadOnly);

        try
        {
            Dictionary<int, string> idMap;
            try { idMap = ReadIdMap(session, dbid); }
            catch { idMap = new Dictionary<int, string>(); }

            ReadNetworkUsage(session, dbid, idMap, result);
        }
        finally
        {
            try { Api.JetCloseDatabase(session, dbid, CloseDatabaseGrbit.None); } catch { }
            try { Api.JetDetachDatabase(session, dbFile); } catch { }
        }

        return result;
    }

    private static Dictionary<int, string> ReadIdMap(Session session, JET_DBID dbid)
    {
        var idMap = new Dictionary<int, string>();
        var cols = Api.GetTableColumns(session, dbid, IdMapTable).ToList();
        var cIdx = cols.First(c => c.Name == "IdIndex").Columnid;
        var cType = cols.First(c => c.Name == "IdType").Columnid;
        var cBlob = cols.First(c => c.Name == "IdBlob").Columnid;

        using var table = new Table(session, dbid, IdMapTable, OpenTableGrbit.None);
        while (Api.TryMoveNext(session, table))
        {
            try
            {
                var idx = Api.RetrieveColumnAsInt32(session, table, cIdx) ?? 0;
                var type = Api.RetrieveColumnAsByte(session, table, cType) ?? 0;
                if (type != 0) continue; // IdType == 0 is the AppId -> path/name map
                var blob = Api.RetrieveColumn(session, table, cBlob);
                if (blob == null) continue;
                var s = Encoding.Unicode.GetString(blob).TrimEnd('\0');
                if (s.Length > 0) idMap[idx] = s;
            }
            catch { /* skip malformed row */ }
        }
        return idMap;
    }

    private static void ReadNetworkUsage(Session session, JET_DBID dbid, Dictionary<int, string> idMap, Result result)
    {
        var cols = Api.GetTableColumns(session, dbid, NetworkUsageTable).ToList();
        var cApp = cols.First(c => c.Name == "AppId").Columnid;
        var cRx = cols.First(c => c.Name == "BytesRecvd").Columnid;
        var cTx = cols.First(c => c.Name == "BytesSent").Columnid;
        var cTs = cols.First(c => c.Name == "TimeStamp").Columnid;

        long minMinute = long.MaxValue;
        long maxMinute = 0;

        using var table = new Table(session, dbid, NetworkUsageTable, OpenTableGrbit.None);
        while (Api.TryMoveNext(session, table))
        {
            result.Rows++;
            try
            {
                var ts = Api.RetrieveColumnAsDateTime(session, table, cTs);
                if (!ts.HasValue || ts.Value.Year < 2000) { result.Skipped++; continue; }

                var appId = Api.RetrieveColumnAsInt32(session, table, cApp) ?? 0;
                var down = Api.RetrieveColumnAsInt64(session, table, cRx) ?? 0;
                var up = Api.RetrieveColumnAsInt64(session, table, cTx) ?? 0;
                if (down <= 0 && up <= 0) { result.Skipped++; continue; }
                if (down < 0) down = 0;
                if (up < 0) up = 0;

                // The SRUM TimeStamp column is a UTC value (retrieved DateTime has Kind=Unspecified).
                var utcMs = new DateTimeOffset(DateTime.SpecifyKind(ts.Value, DateTimeKind.Utc)).ToUnixTimeMilliseconds();
                var utcMinute = utcMs / 60000;
                var hourStartMinute = (utcMinute / 60) * 60;

                var app = ResolveApp(idMap, appId);
                var key = app.Id + "|" + hourStartMinute;
                if (!result.Buckets.TryGetValue(key, out var b))
                {
                    b = new NetBucket
                    {
                        App = app.Id,
                        Name = app.Name,
                        Path = app.Path,
                        Minute = hourStartMinute,
                    };
                    result.Buckets[key] = b;
                }
                b.UpBytes += up;
                b.DownBytes += down;

                if (hourStartMinute < minMinute) minMinute = hourStartMinute;
                if (hourStartMinute > maxMinute) maxMinute = hourStartMinute;
            }
            catch
            {
                result.Skipped++;
            }
        }

        result.EarliestMinute = minMinute == long.MaxValue ? 0 : minMinute;
        result.LatestMinute = maxMinute;
    }

    private static AppIdentity.AppRef ResolveApp(Dictionary<int, string> idMap, int appId)
    {
        if (idMap.TryGetValue(appId, out var raw) && !string.IsNullOrWhiteSpace(raw))
        {
            try
            {
                var r = AppIdentity.Normalize(raw);
                if (!string.IsNullOrEmpty(r.Id)) return r;
            }
            catch { /* fall through to synthetic id */ }
        }
        if (appId == 1) return new AppIdentity.AppRef("system", "系统服务", "");
        return new AppIdentity.AppRef($"srum:{appId}", $"系统服务 #{appId}", "");
    }
}
