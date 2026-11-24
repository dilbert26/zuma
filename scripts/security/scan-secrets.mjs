import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import {
  mkdtemp,
  lstat,
  open,
  opendir,
  rm,
  realpath,
  rmdir,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CAP = 2 * 1024 * 1024;
const BLOB_LIMIT = 1024 * 1024;
const TOTAL_LIMIT = 16 * 1024 * 1024;
const PROCESS_FAILURES = new Set([
  "unavailable",
  "interrupted",
  "timeout",
  "output_limit",
  "stream_error",
  "input_error",
  "incomplete_input",
  "incomplete_output",
  "early_output",
  "cleanup_timeout",
  "cleanup_error",
  "native_tool_unavailable",
  "native_runtime_unavailable",
]);
const utf8 = new TextDecoder("utf-8", { fatal: true });
class Block extends Error {
  constructor(reason, details) {
    super();
    this.reason = reason;
    this.details = details;
  }
}
const fail = (reason, details) => {
  throw new Block(reason, details);
};

// Configuración oficial betterleaks/betterleaks v1.10.1, regla age-secret-key.
// Dato público sintético: sin identidad asociada ni uso criptográfico.
export const SELFTEST = Object.freeze({ version: "1.10.1", rule: "age-secret-key" });
export function scannerCanary() {
  const alphabet = "QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L";
  const payload = alphabet.repeat(2).slice(0, 52) + "Q".repeat(6);
  return Buffer.from("AGE-SECRET-KEY-1" + payload + "\n");
}
const inside = (parent, child) => {
  const relative = path.relative(parent, child);
  return relative !== "" && relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
};
export function environment(configDirectory) {
  if (typeof configDirectory !== "string" || !path.isAbsolute(configDirectory)) {
    fail("invalid_process_configuration");
  }
  const env = {};
  for (const key of ["SystemRoot", "WINDIR", "TEMP", "TMP", "PATHEXT", "COMSPEC"]) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  env.PATH = process.env.PATH ?? process.env.Path ?? "";
  return Object.assign(env, {
    GIT_CONFIG_GLOBAL: path.join(configDirectory, "git-global.conf"),
    GIT_CONFIG_SYSTEM: path.join(configDirectory, "git-system.conf"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
  });
}

// Solo devuelve capturas en memoria; nunca publica mensajes originales.
function runProcess(file, args, options, bootstrap = false) {
  return new Promise((resolve) => {
    const hasInput = options.input !== undefined;
    let child;
    let failure = null;
    let settled = false;
    let inputComplete = !hasInput;
    let length = 0;
    const stdout = [];
    const stderr = [];
    const timers = [];
    const finish = (status, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      timers.forEach(clearTimeout);
      options.signal?.removeEventListener("abort", abort);
      const outputComplete = !!child?.stdout.readableEnded && !!child?.stderr.readableEnded;
      failure ??= !inputComplete
        ? "incomplete_input"
        : !outputComplete
          ? "incomplete_output"
          : null;
      resolve({
        status,
        signal,
        failure,
        inputComplete,
        outputComplete,
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      });
    };
    const stop = (reason) => {
      if (settled || failure) {
        return;
      }
      failure = reason;
      const terminate = (signal) => {
        if (!child?.pid) {
          return;
        }
        if (process.platform !== "win32") {
          try {
            process.kill(-child.pid, signal);
          } catch (error) {
            if (error.code !== "ESRCH") {
              failure = "cleanup_error";
            }
          }
        } else if (bootstrap) {
          void windowsTool(path.join("System32", "taskkill.exe"))
            .then((tool) => {
              const killer = spawn(tool, ["/PID", String(child.pid), "/T", "/F"], {
                shell: false,
                windowsHide: true,
                stdio: "ignore",
              });
              const limit = setTimeout(() => killer.kill(), 2000);
              killer.once("close", () => clearTimeout(limit));
              killer.once("error", () => {
                failure = "cleanup_error";
              });
            })
            .catch(() => {
              failure = "cleanup_error";
              child.kill();
            });
        } else {
          child.kill(signal);
        }
      };
      terminate("SIGTERM");
      timers.push(setTimeout(() => terminate("SIGKILL"), 250));
      timers.push(
        setTimeout(() => {
          failure = "cleanup_timeout";
          child?.stdin?.destroy();
          child?.stdout.destroy();
          child?.stderr.destroy();
          finish(null, null);
        }, 1000),
      );
    };
    const abort = () => stop("interrupted");
    if (options.signal?.aborted) {
      failure = "interrupted";
      finish(null, null);
      return;
    }
    try {
      child = spawn(file, args, {
        cwd: options.cwd,
        env: options.env,
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: [hasInput ? "pipe" : "ignore", "pipe", "pipe"],
      });
    } catch {
      failure = "unavailable";
      finish(null, null);
      return;
    }
    for (const [stream, chunks] of [
      [child.stdout, stdout],
      [child.stderr, stderr],
    ]) {
      stream.on("data", (chunk) => {
        if (settled) {
          return;
        }
        length += chunk.length;
        if (length > (options.cap ?? CAP)) {
          stop("output_limit");
        } else {
          chunks.push(chunk);
        }
        if (stream === child.stdout && options.requireEof && !inputComplete) {
          stop("early_output");
        }
      });
      stream.on("error", () => stop("stream_error"));
    }
    child.on("error", () => stop("unavailable"));
    child.on("close", finish);
    child.on("exit", () => {
      if (process.platform !== "win32" && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") {
            failure = "cleanup_error";
          }
        }
      }
      if (!inputComplete) {
        stop("incomplete_input");
      }
    });
    if (hasInput) {
      child.stdin.on("finish", () => {
        // Confirma el envío al sistema, no el consumo de todos los bytes por el hijo.
        inputComplete = true;
      });
      child.stdin.on("error", () => stop("input_error"));
      child.stdin.on("close", () => {
        if (!inputComplete) {
          stop("incomplete_input");
        }
      });
    }
    options.signal?.addEventListener("abort", abort, { once: true });
    timers.push(setTimeout(() => stop("timeout"), options.timeoutMs));
    if (options.signal?.aborted) {
      abort();
    }
    if (hasInput) {
      child.stdin.end(options.input);
    }
  });
}

const WINDOWS_NATIVE_SOURCE = String.raw`using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.Threading;
public class ZumaNative {
 [StructLayout(LayoutKind.Sequential)] struct STARTUPINFO {
  public int cb; public IntPtr reserved,desktop,title; public int x,y,xs,ys,xc,yc,fill,flags;
  public short show,cbReserved; public IntPtr reserved2,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO info; public IntPtr attributes; }
 [StructLayout(LayoutKind.Sequential)] struct PROCESSINFO { public IntPtr process,thread; public int pid,tid; }
 [StructLayout(LayoutKind.Sequential)] struct BASICLIMIT {
  public long processTime,jobTime; public uint flags; public UIntPtr min,max;
  public uint active; public UIntPtr affinity; public uint priority,scheduling;
 }
 [StructLayout(LayoutKind.Sequential)] struct EXTENDEDLIMIT {
  public BASICLIMIT basic; public ulong r1,r2,r3,r4,r5,r6;
  public UIntPtr processMemory,jobMemory,peakProcess,peakJob;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a,string name);
 [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr job,int kind,ref EXTENDEDLIMIT info,int size);
 [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job,int kind,IntPtr data,int size,IntPtr length);
 [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 [DllImport("kernel32.dll")] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr size);
 [DllImport("kernel32.dll")] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attr,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern bool CreateProcess(string file,StringBuilder args,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref STARTUPINFOEX info,out PROCESSINFO process);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int kind);
 [DllImport("kernel32.dll")] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
 [DllImport("kernel32.dll")] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h,uint timeout);
 [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h,out uint code);
 [StructLayout(LayoutKind.Sequential)] struct FILEINFO {
  public uint attributes,creationLow,creationHigh,accessLow,accessHigh,writeLow,writeHigh;
  public uint volume,sizeHigh,sizeLow,links,indexHigh,indexLow;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern IntPtr CreateFile(string name,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(IntPtr file,out FILEINFO info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]
 static extern uint GetFinalPathNameByHandle(IntPtr file,StringBuilder name,uint size,uint flags);
 [DllImport("advapi32.dll",SetLastError=true)]
 static extern bool GetKernelObjectSecurity(IntPtr file,uint requested,byte[] descriptor,uint size,out uint needed);
 static byte[] Descriptor(IntPtr file,uint requested) {
  uint size;
  GetKernelObjectSecurity(file,requested,null,0,out size);
  if(size==0 || size>65536) throw new IOException();
  byte[] bytes=new byte[size];
  uint received;
  if(!GetKernelObjectSecurity(file,requested,bytes,size,out received) || received!=size) throw new IOException();
  return bytes;
 }
 static int Security(string name) {
  // No se habilitan privilegios. Sin acceso a SACL se informa cobertura incompleta.
  bool complete=true;
  IntPtr file=CreateFile(name,0x01020080,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
  if(file==new IntPtr(-1)) {
   complete=false;
   file=CreateFile(name,0x00020080,7,IntPtr.Zero,3,0x00200000,IntPtr.Zero);
  }
  if(file==new IntPtr(-1)) return 125;
  try {
   FILEINFO before,after;
   if(!GetFileInformationByHandle(file,out before) || (before.attributes&~0xA7u)!=0) return 125;
   byte[] descriptor=Descriptor(file,complete?15u:7u);
   StringBuilder canonical=new StringBuilder(32768);
   uint length=GetFinalPathNameByHandle(file,canonical,(uint)canonical.Capacity,0);
   if(length==0 || length>=canonical.Capacity) return 125;
   byte[] second=Descriptor(file,complete?15u:7u);
   if(Convert.ToBase64String(descriptor)!=Convert.ToBase64String(second) ||
      !GetFileInformationByHandle(file,out after) || before.attributes!=after.attributes ||
      before.volume!=after.volume || before.indexHigh!=after.indexHigh || before.indexLow!=after.indexLow ||
      before.sizeHigh!=after.sizeHigh || before.sizeLow!=after.sizeLow ||
      before.writeHigh!=after.writeHigh || before.writeLow!=after.writeLow) return 125;
   string digest;
   using(var hash=System.Security.Cryptography.SHA256.Create()) {
    digest=BitConverter.ToString(hash.ComputeHash(descriptor)).Replace("-","").ToLowerInvariant();
   }
   ulong id=((ulong)before.indexHigh<<32)|before.indexLow;
   Console.Write((complete?"1":"0")+"|"+before.attributes+"|"+digest+"|"+before.volume+"|"+id+"|"+
    Convert.ToBase64String(Encoding.UTF8.GetBytes(canonical.ToString())));
   return 0;
  } finally { CloseHandle(file); }
 }
 static string Quote(string value) {
  StringBuilder text=new StringBuilder("\""); int slashes=0;
  foreach(char c in value) {
   if(c=='\\') { slashes++; continue; }
   text.Append('\\',c=='"'?slashes*2+1:slashes); slashes=0; text.Append(c);
  }
  text.Append('\\',slashes*2); text.Append('"'); return text.ToString();
 }
 static int Run(string[] args) {
  IntPtr job=IntPtr.Zero,list=IntPtr.Zero,jobValue=IntPtr.Zero;
  PROCESSINFO process=new PROCESSINFO();
  try {
   job=CreateJobObject(IntPtr.Zero,null);
   EXTENDEDLIMIT limits=new EXTENDEDLIMIT(); limits.basic.flags=0x2000;
   if(job==IntPtr.Zero || !SetInformationJobObject(job,9,ref limits,Marshal.SizeOf(limits))) return 125;
   IntPtr size=IntPtr.Zero;
   InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);
   list=Marshal.AllocHGlobal(size);
   if(!InitializeProcThreadAttributeList(list,1,0,ref size)) return 125;
   jobValue=Marshal.AllocHGlobal(IntPtr.Size); Marshal.WriteIntPtr(jobValue,job);
   // JOB_LIST asigna el trabajo durante CreateProcess; no hay ventana previa a AssignJob.
   if(!UpdateProcThreadAttribute(list,0,new IntPtr(0x2000D),jobValue,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero)) return 125;
   STARTUPINFOEX startup=new STARTUPINFOEX();
   startup.info.cb=Marshal.SizeOf(startup); startup.info.flags=0x100; startup.attributes=list;
   startup.info.input=GetStdHandle(-10); startup.info.output=GetStdHandle(-11); startup.info.error=GetStdHandle(-12);
   foreach(IntPtr handle in new IntPtr[]{startup.info.input,startup.info.output,startup.info.error}) {
    if(!SetHandleInformation(handle,1,1)) return 125;
   }
   StringBuilder command=new StringBuilder();
   for(int i=1;i<args.Length;i++) { if(i>1) command.Append(' '); command.Append(Quote(args[i])); }
   if(!CreateProcess(args[1],command,IntPtr.Zero,IntPtr.Zero,true,0x80000|0x08000000|4,IntPtr.Zero,null,ref startup,out process)) return 125;
   if(ResumeThread(process.thread)==0xFFFFFFFF) return 125;
   if(WaitForSingleObject(process.process,0xFFFFFFFF)!=0) return 125;
   uint code; if(!GetExitCodeProcess(process.process,out code)) return 125;
   if(!TerminateJobObject(job,125)) return 125;
   IntPtr accounting=Marshal.AllocHGlobal(48);
   try {
    Stopwatch wait=Stopwatch.StartNew();
    do {
     if(!QueryInformationJobObject(job,1,accounting,48,IntPtr.Zero)) return 125;
     if(Marshal.ReadInt32(accounting,40)==0) return unchecked((int)code);
     Thread.Sleep(10);
    } while(wait.ElapsedMilliseconds<2000);
    return 125;
   } finally { Marshal.FreeHGlobal(accounting); }
  } finally {
   if(job!=IntPtr.Zero) CloseHandle(job);
   if(process.thread!=IntPtr.Zero) CloseHandle(process.thread);
   if(process.process!=IntPtr.Zero) CloseHandle(process.process);
   if(list!=IntPtr.Zero) { DeleteProcThreadAttributeList(list); Marshal.FreeHGlobal(list); }
   if(jobValue!=IntPtr.Zero) Marshal.FreeHGlobal(jobValue);
  }
 }
 static int Inspect(string root,int maxEntries,int maxDepth,int maxMs) {
  int count=0; Stopwatch timer=Stopwatch.StartNew();
  System.Collections.Generic.Stack<Tuple<string,int>> pending=new System.Collections.Generic.Stack<Tuple<string,int>>();
  pending.Push(Tuple.Create(root,0));
  while(pending.Count>0) {
   var next=pending.Pop();
   if(++count>maxEntries || next.Item2>maxDepth || timer.ElapsedMilliseconds>maxMs) return 21;
   FileAttributes attributes=File.GetAttributes(next.Item1);
   if((attributes&FileAttributes.ReparsePoint)!=0) return 20;
   if((attributes&FileAttributes.Device)!=0) return 22;
   if((attributes&FileAttributes.Directory)!=0) {
    foreach(string entry in Directory.EnumerateFileSystemEntries(next.Item1)) {
     if(pending.Count+count>=maxEntries) return 21;
     pending.Push(Tuple.Create(entry,next.Item2+1));
    }
   }
  }
  return 0;
 }
 public static int Main(string[] args) {
  try {
    if(args.Length==2 && args[0]=="registry-attributes") {
     string current=Path.GetFullPath(args[1]);
     while(!String.IsNullOrEmpty(current)) {
      FileAttributes attributes=File.GetAttributes(current);
      if((attributes&FileAttributes.ReparsePoint)!=0) return 20;
      if((attributes&FileAttributes.Device)!=0) return 22;
      current=Path.GetDirectoryName(current);
     }
     return 0;
    }
   if(args.Length>=2 && args[0]=="run") return Run(args);
   if(args.Length==2 && args[0]=="security") return Security(args[1]);
   if(args.Length==2 && args[0]=="attributes")
    return (File.GetAttributes(args[1])&FileAttributes.ReparsePoint)!=0?20:0;
   if(args.Length==5 && args[0]=="inspect")
    return Inspect(args[1],Int32.Parse(args[2]),Int32.Parse(args[3]),Int32.Parse(args[4]));
   return 125;
  } catch { return 125; }
 }
}`;

let nativeRuntime;
let nativeDirectory;
async function windowsTool(name) {
  const base = process.env.SystemRoot;
  if (!base || !path.isAbsolute(base)) {
    fail("native_tool_unavailable");
  }
  const system = await realpath(base);
  const candidate = path.join(system, name);
  if (!inside(system, candidate)) {
    fail("native_tool_unavailable");
  }
  const info = await lstat(candidate);
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    info.size > 64 * 1024 * 1024 ||
    path.relative(candidate, await realpath(candidate)) !== ""
  ) {
    fail("native_tool_unavailable");
  }
  return candidate;
}

async function executable(file, env) {
  if (path.isAbsolute(file)) {
    if (!(await lstat(file)).isFile()) {
      fail("unavailable");
    }
    return file;
  }
  if (path.basename(file) !== file) {
    fail("unavailable");
  }
  for (const directory of (env.PATH ?? "").split(path.delimiter)) {
    if (!directory || !path.isAbsolute(directory)) {
      continue;
    }
    for (const suffix of process.platform === "win32" ? [".exe", ""] : [""]) {
      const candidate = path.join(directory, file.endsWith(".exe") ? file : file + suffix);
      try {
        const info = await lstat(candidate);
        if (info.isFile() && !info.isSymbolicLink()) {
          return candidate;
        }
      } catch {}
    }
  }
  fail("unavailable");
}

// El auxiliar efímero usa un Job Object de Windows, sin shell ni dependencia instalada.
async function windowsRuntime() {
  if (!nativeRuntime) {
    nativeRuntime = (async () => {
      const directory = await mkdtemp(path.join(tmpdir(), "zuma-security-runtime-"));
      nativeDirectory = directory;
      try {
        const framework = path.join(
          "Microsoft.NET",
          process.arch === "ia32" ? "Framework" : "Framework64",
          "v4.0.30319",
        );
        const compiler = await windowsTool(path.join(framework, "csc.exe"));
        const assembly = await windowsTool(path.join(framework, "System.dll"));
        const launcher = path.join(directory, "guard.exe");
        const source = path.join(directory, "guard.cs");
        await writeFile(source, WINDOWS_NATIVE_SOURCE, { mode: 0o600 });
        const output = await runProcess(
          compiler,
          [
            "/nologo",
            "/noconfig",
            "/target:exe",
            "/platform:anycpu",
            "/reference:" + assembly,
            "/out:" + launcher,
            source,
          ],
          {
            cwd: directory,
            env: {
              SystemRoot: process.env.SystemRoot,
              PATH: process.env.PATH,
              TEMP: directory,
              TMP: directory,
            },
            timeoutMs: 20000,
            cap: CAP,
          },
          true,
        );
        const info = await lstat(launcher).catch(() => null);
        if (output.failure || output.status !== 0 || !info?.isFile() || info.isSymbolicLink()) {
          fail("native_runtime_unavailable");
        }
        return { directory, launcher };
      } catch (error) {
        await removeTemporaryTree(directory, "zuma-security-runtime-");
        nativeDirectory = undefined;
        throw error;
      }
    })();
  }
  return nativeRuntime;
}

export async function disposeRuntime() {
  if (nativeRuntime) {
    const pending = nativeRuntime;
    nativeRuntime = undefined;
    let runtime;
    try {
      runtime = await pending;
    } catch {
      if (nativeDirectory) {
        await removeTemporaryTree(nativeDirectory, "zuma-security-runtime-");
        nativeDirectory = undefined;
      }
      return;
    }
    await removeTemporaryTree(runtime.directory, "zuma-security-runtime-");
    nativeDirectory = undefined;
  }
}

export async function removeTemporaryTree(directory, prefix) {
  const absolute = path.resolve(directory);
  const parent = await realpath(path.dirname(absolute));
  const info = await lstat(absolute);
  if (
    parent !== (await realpath(tmpdir())) ||
    !path.basename(absolute).startsWith(prefix) ||
    info.isSymbolicLink() ||
    !info.isDirectory()
  ) {
    fail("unsafe_cleanup_target");
  }
  // fs.rm elimina enlaces/junctions como entradas; no recorre sus destinos.
  await rm(absolute, { recursive: true, force: false, maxRetries: 3, retryDelay: 100 });
}

export async function execute(file, args, options) {
  try {
    const target = await executable(file, options.env);
    if (process.platform === "win32") {
      const runtime = await windowsRuntime();
      return await runProcess(runtime.launcher, ["run", target, ...args], options);
    }
    return await runProcess(target, args, options);
  } catch (error) {
    return {
      status: null,
      signal: null,
      failure: error instanceof Block ? error.reason : "unavailable",
      inputComplete: false,
      outputComplete: false,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
    };
  }
}

async function nativeMetadata(mode, target, cwd, checkpoint, limits) {
  if (process.platform !== "win32") {
    return;
  }
  const runtime = await windowsRuntime();
  checkpoint();
  const args =
    mode === "inspect"
      ? [mode, target, String(limits.entries), String(limits.depth), String(limits.ms)]
      : [mode, target];
  const output = await runProcess(runtime.launcher, args, {
    cwd,
    env: environment(cwd),
    timeoutMs: limits?.ms ?? 3000,
    cap: CAP,
  });
  checkpoint();
  if (output.failure === "timeout") {
    fail("object_store_limit");
  }
  if (output.failure || output.stderr.length || output.stdout.length) {
    fail("object_store_error");
  }
  if (output.status === 20) {
    fail("object_store_link");
  }
  if (output.status === 21) {
    fail("object_store_limit");
  }
  if (output.status !== 0) {
    fail("object_store_error");
  }
}

async function noRedirect(target, cwd, checkpoint) {
  let info;
  try {
    info = await lstat(target);
  } catch (error) {
    fail(error.code === "ENOENT" ? "invalid_repository_layout" : "object_store_error");
  }
  if (info.isSymbolicLink()) {
    fail("object_store_link");
  }
  await nativeMetadata("attributes", target, cwd, checkpoint);
  return info;
}

async function inspectObjects(objects, cwd, checkpoint, supplied = {}) {
  const limits = {
    entries: Math.min(supplied.entries ?? 10000, 10000),
    depth: Math.min(supplied.depth ?? 4, 4),
    ms: Math.min(supplied.ms ?? 3000, 3000),
  };
  if (Object.values(limits).some((value) => !Number.isSafeInteger(value) || value < 1)) {
    fail("object_store_limit");
  }
  const started = performance.now();
  const initial = await lstat(objects, { bigint: true });
  if (initial.isSymbolicLink()) {
    fail("object_store_link");
  }
  if (!initial.isDirectory()) {
    fail("object_store_special");
  }
  await nativeMetadata("inspect", objects, cwd, checkpoint, limits);
  const records = [];
  const walk = async (target, relative, depth) => {
    checkpoint();
    if (
      records.length >= limits.entries ||
      depth > limits.depth ||
      performance.now() - started > limits.ms
    ) {
      fail("object_store_limit");
    }
    const info = await lstat(target, { bigint: true });
    if (info.isSymbolicLink()) {
      fail("object_store_link");
    }
    if (
      (!info.isDirectory() && !info.isFile()) ||
      info.dev !== initial.dev ||
      (info.isFile() && info.nlink > 1n)
    ) {
      fail("object_store_special");
    }
    if (relative === "info/alternates" || relative === "info/http-alternates") {
      fail("unsupported_object_store");
    }
    records.push([
      relative,
      info.isDirectory(),
      String(info.dev),
      String(info.ino),
      String(info.size),
      String(info.mtimeNs),
      String(info.ctimeNs),
    ]);
    if (info.isDirectory()) {
      const directory = await opendir(target);
      for await (const entry of directory) {
        await walk(
          path.join(target, entry.name),
          relative ? relative + "/" + entry.name : entry.name,
          depth + 1,
        );
      }
    }
  };
  await walk(objects, "", 0);
  checkpoint();
  if (performance.now() - started > limits.ms) {
    fail("object_store_limit");
  }
  return createHash("sha256")
    .update(JSON.stringify(records.sort((a, b) => a[0].localeCompare(b[0]))))
    .digest("hex");
}

// La captura nativa incluye propietario, grupo, DACL, atributos e identidad.
// SACL solo se declara verificada si el token ya permite leerla, sin elevar permisos.
export async function scannerSecurity(file, cwd, checkpoint) {
  if (process.platform !== "win32") {
    // Node no proporciona ACL extendidas/xattrs portables: nunca autoriza cambios de ctime.
    return { fingerprint: "posix-node-metadata-only", complete: false };
  }
  const runtime = await windowsRuntime();
  checkpoint();
  const result = await runProcess(runtime.launcher, ["security", file], {
    cwd,
    env: environment(cwd),
    timeoutMs: 3000,
    cap: 128 * 1024,
  });
  checkpoint();
  if (result.failure || result.status !== 0 || result.stderr.length) {
    fail("scanner_security_unverifiable");
  }
  const match =
    /^([01])\|([0-9]{1,10})\|([a-f0-9]{64})\|([0-9]+)\|([0-9]+)\|([A-Za-z0-9+/=]+)$/.exec(
      utf8.decode(result.stdout),
    );
  if (!match) {
    fail("scanner_security_unverifiable");
  }
  return {
    fingerprint: match[2] + ":" + match[3],
    complete: match[1] === "1",
    dev: BigInt(match[4]),
    ino: BigInt(match[5]),
    canonical: utf8.decode(Buffer.from(match[6], "base64")),
  };
}

// lstat evita seguir el enlace final; BigInt preserva la identidad nativa completa.
const SCANNER_IO = {
  lstat: (file) => lstat(file, { bigint: true }),
  open,
  realpath,
  security: scannerSecurity,
};
const SCANNER_FIELDS = [
  "dev",
  "ino",
  "size",
  "mtimeMs",
  "mtimeNs",
  "birthtimeMs",
  "birthtimeNs",
  "mode",
  "uid",
  "gid",
  "nlink",
];
function exactScannerMetadata(info) {
  return [...SCANNER_FIELDS, "ctimeMs", "ctimeNs"].every((key) => typeof info[key] === "bigint");
}
function stableScanner(expected, observed, includeCtime = true) {
  return (
    exactScannerMetadata(expected) &&
    exactScannerMetadata(observed) &&
    observed.isFile() &&
    !observed.isSymbolicLink() &&
    SCANNER_FIELDS.every((key) => expected[key] === observed[key]) &&
    (!includeCtime ||
      (expected.ctimeMs === observed.ctimeMs && expected.ctimeNs === observed.ctimeNs))
  );
}

async function scannerSnapshot(file, cwd, checkpoint, io) {
  checkpoint();
  const info = await io.lstat(file);
  if (!info.isFile() || info.isSymbolicLink()) {
    fail("invalid_scanner_file");
  }
  if (!exactScannerMetadata(info)) {
    fail("scanner_security_unverifiable");
  }
  if (info.size < 1n || info.size > 256n * 1024n * 1024n) {
    fail("scanner_size_limit");
  }
  const canonical = await io.realpath(file);
  const security = await io.security(file, cwd, checkpoint);
  if (
    typeof security?.fingerprint !== "string" ||
    typeof security.complete !== "boolean" ||
    (security.dev !== undefined && security.dev !== info.dev) ||
    (security.ino !== undefined && security.ino !== info.ino) ||
    (security.canonical !== undefined &&
      path.relative(path.toNamespacedPath(canonical), security.canonical) !== "")
  ) {
    fail("scanner_security_unverifiable");
  }
  if (
    !stableScanner(info, await io.lstat(file)) ||
    path.relative(canonical, await io.realpath(file)) !== ""
  ) {
    fail("scanner_changed");
  }
  return { info, canonical, security };
}

// io permite pruebas deterministas de carreras; la CLI no acepta ni inyecta este adaptador.
export async function verifyScanner(file, expected, cwd, checkpoint, io = SCANNER_IO, original) {
  if (expected === undefined || expected === "") {
    fail("missing_scanner_sha256");
  }
  if (typeof expected !== "string" || !/^[a-fA-F0-9]{64}$/.test(expected)) {
    fail("invalid_scanner_sha256");
  }
  let before;
  try {
    before = await scannerSnapshot(file, cwd, checkpoint, io);
  } catch (error) {
    if (error instanceof Block) {
      throw error;
    }
    fail("unavailable");
  }
  const { info, canonical, security } = before;
  if (original) {
    if (
      !stableScanner(original.info, info, false) ||
      path.relative(original.canonical, canonical) !== "" ||
      security.fingerprint !== original.security.fingerprint ||
      security.complete !== original.security.complete
    ) {
      fail("scanner_changed");
    }
    if (
      (info.ctimeMs !== original.info.ctimeMs || info.ctimeNs !== original.info.ctimeNs) &&
      !security.complete
    ) {
      fail("scanner_security_unverifiable");
    }
  }
  const handle = await io.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!stableScanner(info, opened)) {
      fail("scanner_changed");
    }
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    // Solo el tamaño acotado se convierte para leer buffers; dev e ino permanecen BigInt.
    const fileSize = Number(opened.size);
    let offset = 0;
    while (offset < fileSize) {
      checkpoint();
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, fileSize - offset),
        offset,
      );
      if (!bytesRead) {
        fail("scanner_changed");
      }
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (!stableScanner(opened, after)) {
      fail("scanner_changed");
    }
    if (hash.digest("hex") !== expected.toLowerCase()) {
      fail("scanner_sha256_mismatch");
    }
    const final = await scannerSnapshot(file, cwd, checkpoint, io);
    if (
      !stableScanner(opened, final.info) ||
      path.relative(canonical, final.canonical) !== "" ||
      security.fingerprint !== final.security.fingerprint ||
      security.complete !== final.security.complete
    ) {
      fail("scanner_changed");
    }
    return { ...final, expectedSha256: expected.toLowerCase() };
  } finally {
    await handle.close();
  }
}

export async function sameScanner(file, identity, cwd, checkpoint, io = SCANNER_IO) {
  const checked = await verifyScanner(file, identity.expectedSha256, cwd, checkpoint, io, identity);
  // Solo se actualiza tras comprobar hash, descriptor, ruta y metadatos estables.
  identity.info.ctimeMs = checked.info.ctimeMs;
  identity.info.ctimeNs = checked.info.ctimeNs;
}

function processFailure(response) {
  if (!response || typeof response !== "object") {
    return "invalid_response";
  }
  if (response.failure) {
    return PROCESS_FAILURES.has(response.failure) ? response.failure : "process_error";
  }
  if (response.inputComplete !== true) {
    return "incomplete_input";
  }
  if (response.outputComplete !== true) {
    return "incomplete_output";
  }
  if (
    response.signal ||
    !Number.isInteger(response.status) ||
    !Buffer.isBuffer(response.stdout) ||
    !Buffer.isBuffer(response.stderr)
  ) {
    return "invalid_response";
  }
  return null;
}

// La captura original permanece en memoria. El resultado público solo contiene metadatos seguros.
// El verificador inyectable permite reproducir fallos; la CLI siempre usa sameScanner.
export async function checkedScannerExecution(file, args, options, verify, run = execute) {
  if (typeof verify !== "function") {
    fail("invalid_process_configuration");
  }
  await verify();
  let response;
  let executionFailed = false;
  let integrityFailure;
  try {
    response = await run(file, args, options);
  } catch {
    executionFailed = true;
  } finally {
    try {
      await verify();
    } catch (error) {
      integrityFailure = error instanceof Block ? error.reason : "scanner_security_unverifiable";
    }
  }
  const diagnosticPresent = Buffer.isBuffer(response?.stderr) && response.stderr.length > 0;
  const transportFailure = executionFailed ? "internal_error" : processFailure(response);
  const executionReason =
    transportFailure ??
    (args[0] === "stdin" && diagnosticPresent
      ? "scanner_diagnostic"
      : args[0] === "stdin" && ![0, 10].includes(response.status)
        ? "scanner_error"
        : null);
  const details = {
    execution: {
      exitCode: Number.isSafeInteger(response?.status) ? response.status : null,
      reason: executionReason,
      diagnosticPresent,
    },
    integrity: { verified: !integrityFailure, reason: integrityFailure ?? null },
  };
  if (integrityFailure || executionReason) {
    fail(integrityFailure ?? executionReason, details);
  }
  return response;
}

function parseFindings(data, requiredRule) {
  let findings;
  try {
    findings = JSON.parse(utf8.decode(data));
  } catch {
    fail("invalid_scanner_report");
  }
  const valid = (item) => {
    if (!item || Array.isArray(item) || typeof item !== "object") {
      return false;
    }
    const positive = (key) => Number.isSafeInteger(item[key]) && item[key] > 0;
    return (
      typeof item.RuleID === "string" &&
      item.RuleID.length > 0 &&
      typeof item.Description === "string" &&
      typeof item.Match === "string" &&
      typeof item.Fingerprint === "string" &&
      item.Fingerprint.length > 0 &&
      typeof item.File === "string" &&
      item.Secret === "REDACTED" &&
      ["StartLine", "EndLine", "StartColumn", "EndColumn"].every(positive) &&
      item.EndLine >= item.StartLine &&
      (item.EndLine !== item.StartLine || item.EndColumn >= item.StartColumn)
    );
  };
  if (!Array.isArray(findings) || !findings.every(valid)) {
    fail("invalid_scanner_report");
  }
  if (
    requiredRule &&
    findings.length > 0 &&
    !findings.some((item) => item.RuleID === requiredRule)
  ) {
    fail("canary_rule_not_detected");
  }
  return findings.length;
}

// La API recibe permisos confiables explícitos; la CLI verifica el registro revisado.
const BINARY_APPROVALS = Object.freeze([]);
// Huella semántica revisada: cambiar solo con autorización humana, junto al registro.
const REVIEWED_REGISTRY_SHA256 = "8b7604bde10534c94f6b5a458a6e3fde5ee8419c481fdf739903bff3174f2caf";
// Bytes exactos del registro ya revisado; no se deriva una nueva autorización en ejecución.
const REVIEWED_REGISTRY_BYTES_SHA256 =
  "443a213a088d2993eb8753211135648651565144d10ba20700cc0060cf32d8b9";
const REGISTRY_LIMIT = 64 * 1024;
const REGISTRY_IO = {
  lstat: (file) => lstat(file, { bigint: true }),
  open,
  realpath,
  lstat: (file) => lstat(file, { bigint: true }),
  open,
  realpath,
  attributes: async (file, checkpoint) => {
    if (process.platform === "win32") {
      const runtime = await windowsRuntime();
      try {
        await nativeMetadata("registry-attributes", file, runtime.directory, checkpoint);
      } catch {
        fail("invalid_binary_registry");
      }
    }
  },
};

// Primitiva de lectura comprobable con fixtures; no concede autorizaciones binarias.
// La CLI conserva la ruta fija y ambas huellas revisadas en loadApprovedBinaries.
export async function readPinnedRegistry(file, expectedSha256, io = REGISTRY_IO) {
  io = { ...REGISTRY_IO, ...io };
  const deadline = performance.now() + 30000;
  const checkpoint = () => {
    if (performance.now() >= deadline) {
      fail("binary_registry_error");
    }
  };
  if (
    typeof file !== "string" ||
    !path.isAbsolute(file) ||
    !/^[a-f0-9]{64}$/.test(expectedSha256)
  ) {
    fail("invalid_binary_registry");
  }
  const snapshot = async () => {
    checkpoint();
    const absolute = path.resolve(file);
    const parents = [];
    let current = path.dirname(absolute);
    for (;;) {
      const info = await io.lstat(current);
      if (
        !info.isDirectory() ||
        info.isSymbolicLink() ||
        !["dev", "ino", "mode", "uid", "gid"].every((field) => typeof info[field] === "bigint")
      ) {
        fail("invalid_binary_registry");
      }
      parents.push([current, info.dev, info.ino, info.mode, info.uid, info.gid]);
      const parent = path.dirname(current);
      if (parent === current) {
        break;
      }
      current = parent;
    }
    const info = await io.lstat(absolute);
    if (
      !info.isFile() ||
      info.isSymbolicLink() ||
      info.nlink !== 1n ||
      !exactScannerMetadata(info) ||
      info.size > BigInt(REGISTRY_LIMIT)
    ) {
      fail("invalid_binary_registry");
    }
    await io.attributes(absolute, checkpoint);
    checkpoint();
    return { info, parents, canonical: await io.realpath(absolute) };
  };
  const same = (before, after) =>
    stableScanner(before.info, after.info) &&
    before.canonical === after.canonical &&
    before.parents.length === after.parents.length &&
    before.parents.every((entry, index) =>
      entry.every((value, field) => value === after.parents[index][field]),
    );
  try {
    const before = await snapshot();
    const handle = await io.open(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
    try {
      const opened = await handle.stat({ bigint: true });
      if (!stableScanner(before.info, opened)) {
        fail("invalid_binary_registry");
      }
      const data = Buffer.alloc(Number(opened.size));
      for (let offset = 0; offset < data.length;) {
        checkpoint();
        const requested = Math.min(16 * 1024, data.length - offset);
        const { bytesRead } = await handle.read(data, offset, requested, offset);
        if (
          !Number.isSafeInteger(bytesRead) ||
          bytesRead <= 0 ||
          bytesRead > requested ||
          offset + bytesRead > REGISTRY_LIMIT
        ) {
          fail("invalid_binary_registry");
        }
        offset += bytesRead;
      }
      if (
        !stableScanner(opened, await handle.stat({ bigint: true })) ||
        !same(before, await snapshot())
      ) {
        fail("invalid_binary_registry");
      }
      if (createHash("sha256").update(data).digest("hex") !== expectedSha256) {
        fail("unreviewed_binary_registry");
      }
      return data;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error instanceof Block) {
      throw error;
    }
    fail("binary_registry_error");
  }
}
function binaryApprovals(records = BINARY_APPROVALS) {
  if (!Array.isArray(records) || records.length > 1000) {
    fail("invalid_binary_approvals");
  }
  const approvals = new Map();
  for (const record of records) {
    if (
      !record ||
      Array.isArray(record) ||
      Object.keys(record).sort().join(",") !== "blob,path,reason,sha256,type" ||
      typeof record.path !== "string" ||
      record.path.startsWith("/") ||
      /[\0\\*?]/.test(record.path) ||
      record.path.split("/").some((part) => ["", ".", ".."].includes(part)) ||
      typeof record.blob !== "string" ||
      !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(record.blob) ||
      typeof record.sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(record.sha256) ||
      typeof record.reason !== "string" ||
      !record.reason.trim() ||
      record.type !== "image/x-icon" ||
      approvals.has(record.path)
    ) {
      fail("invalid_binary_approvals");
    }
    approvals.set(record.path, Object.freeze({ ...record }));
  }
  return approvals;
}

export async function loadApprovedBinaries(
  file = path.join(PROJECT_ROOT, "security", "approved-binaries.json"),
) {
  try {
    const data = await readPinnedRegistry(file, REVIEWED_REGISTRY_BYTES_SHA256);
    const records = [...binaryApprovals(JSON.parse(utf8.decode(data))).values()];
    const canonical = records.map(({ path, blob, sha256, reason, type }) => ({
      path,
      blob,
      sha256,
      reason,
      type,
    }));
    const digest = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
    if (digest !== REVIEWED_REGISTRY_SHA256) {
      fail("unreviewed_binary_registry");
    }
    return records;
  } catch (error) {
    if (error instanceof Block) {
      throw error;
    }
    fail("binary_registry_error");
  }
}

// Reconoce solo el contenedor ICO y sus límites; no decodifica ni certifica imágenes.
function binaryType(data) {
  if (data.length < 22 || data.readUInt16LE(0) !== 0 || data.readUInt16LE(2) !== 1) {
    return null;
  }
  const count = data.readUInt16LE(4);
  const directoryEnd = 6 + 16 * count;
  if (count === 0 || count > 256 || directoryEnd > data.length) {
    return null;
  }
  let end = directoryEnd;
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + 16 * index;
    const size = data.readUInt32LE(entry + 8);
    const offset = data.readUInt32LE(entry + 12);
    if (
      data[entry + 3] !== 0 ||
      size === 0 ||
      offset < directoryEnd ||
      offset + size > data.length
    ) {
      return null;
    }
    end = Math.max(end, offset + size);
  }
  return end === data.length ? "image/x-icon" : null;
}

// Solo admite el índice normal o los nombres temporales que utiliza git commit.
async function effectiveIndex(repo, requested, cwd, checkpoint) {
  const gitDirectory = path.join(repo, ".git");
  if (
    requested !== undefined &&
    (typeof requested !== "string" || !requested || requested.includes("\0"))
  ) {
    fail("invalid_effective_index");
  }
  if (
    requested !== undefined &&
    (requested.split(path.sep).includes("..") ||
      requested.endsWith(path.sep) ||
      (process.platform === "win32" &&
        (requested.split("/").includes("..") || requested.endsWith("/"))))
  ) {
    fail("unsupported_effective_index");
  }
  const requestedFile =
    requested === undefined ? path.join(gitDirectory, "index") : path.resolve(requested);
  const parent = await realpath(path.dirname(requestedFile)).catch(() =>
    fail("unsupported_effective_index"),
  );
  if (
    path.relative(gitDirectory, parent) !== "" ||
    !/^(index|index\.lock|next-index-[0-9]+\.lock)$/.test(path.basename(requestedFile)) ||
    path.relative(gitDirectory, await realpath(gitDirectory)) !== ""
  ) {
    fail("unsupported_effective_index");
  }
  await noRedirect(path.dirname(requestedFile), cwd, checkpoint);
  const file = path.join(gitDirectory, path.basename(requestedFile));
  const selected = { file, allowMissing: path.basename(file) === "index" };
  return { ...selected, snapshot: await indexSnapshot(selected, cwd, checkpoint) };
}

async function indexSnapshot(selected, cwd, checkpoint) {
  checkpoint();
  const metadata = async () => {
    const info = await lstat(selected.file, { bigint: true }).catch((error) => {
      if (error.code === "ENOENT" && selected.allowMissing) {
        return null;
      }
      fail("unavailable_effective_index");
    });
    if (!info) {
      return null;
    }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1n) {
      fail("unsafe_effective_index");
    }
    if (info.size > BigInt(CAP)) {
      fail("effective_index_size_limit");
    }
    await nativeMetadata("attributes", selected.file, cwd, checkpoint);
    if (path.relative(selected.file, await realpath(selected.file)) !== "") {
      fail("unsafe_effective_index");
    }
    return info;
  };
  const before = await metadata();
  if (!before) {
    return null;
  }
  const handle = await open(selected.file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!stableScanner(before, opened)) {
      fail("index_changed");
    }
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(64 * 1024);
    const size = Number(opened.size);
    for (let offset = 0; offset < size;) {
      checkpoint();
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, size - offset),
        offset,
      );
      if (!bytesRead) {
        fail("index_changed");
      }
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    const after = await metadata();
    if (
      !stableScanner(opened, await handle.stat({ bigint: true })) ||
      !after ||
      !stableScanner(opened, after)
    ) {
      fail("index_changed");
    }
    return { info: after, sha256: hash.digest("hex") };
  } finally {
    await handle.close();
  }
}

async function recheckIndex(selected, cwd, checkpoint) {
  const current = await indexSnapshot(selected, cwd, checkpoint);
  if (
    !selected.snapshot !== !current ||
    (current &&
      (!stableScanner(selected.snapshot.info, current.info) ||
        selected.snapshot.sha256 !== current.sha256))
  ) {
    fail("index_changed");
  }
}

// El ejecutor inyectable se utiliza exclusivamente para pruebas de fallos.
export async function scanIndex(options = {}, run = execute) {
  const start = performance.now();
  const result = {
    code: 2,
    reason: "internal_error",
    phase: "repository",
    entries: 0,
    blobs: 0,
    bytes: 0,
    findings: 0,
    entry: null,
    approvedBinaryFiles: 0,
    approvedBinaryBlobs: 0,
    approvedBinaryBytes: 0,
  };
  let cwd;
  let scannerIdentity;
  let selectedIndex;
  const deadline = start + (options.totalTimeoutMs ?? 60000);
  const checkpoint = () => {
    if (options.signal?.aborted) {
      fail("interrupted");
    }
    if (performance.now() >= deadline) {
      fail("timeout");
    }
  };
  const call = async (file, args, input, timeoutMs, requireEof = false) => {
    checkpoint();
    const protectedScanner = file === options.betterleaks && scannerIdentity;
    const processOptions = {
      cwd,
      env: {
        ...environment(cwd),
        ...(selectedIndex && file === (options.git ?? "git")
          ? { GIT_INDEX_FILE: selectedIndex.file }
          : {}),
      },
      input,
      signal: options.signal,
      cap: CAP,
      phase: result.phase,
      requireEof,
      timeoutMs: Math.max(1, Math.min(timeoutMs, Math.ceil(deadline - performance.now()))),
    };
    const response = protectedScanner
      ? await checkedScannerExecution(
          file,
          args,
          processOptions,
          () => sameScanner(file, scannerIdentity, cwd, checkpoint),
          run,
        )
      : await run(file, args, processOptions);
    const failure = processFailure(response);
    if (failure) {
      fail(failure);
    }
    checkpoint();
    return response;
  };
  const git = async (args, input) => {
    const response = await call(
      options.git ?? "git",
      ["-c", "core.fsmonitor=false", "-C", options.repo, ...args],
      input,
      options.gitTimeoutMs ?? 10000,
    );
    if (response.status !== 0 || response.stderr.length !== 0) {
      fail("git_error");
    }
    return response.stdout;
  };
  try {
    for (const key of ["totalTimeoutMs", "gitTimeoutMs", "scanTimeoutMs"]) {
      if (
        options[key] !== undefined &&
        (!Number.isSafeInteger(options[key]) || options[key] <= 0)
      ) {
        fail("invalid_options");
      }
    }
    if (
      typeof options.repo !== "string" ||
      !path.isAbsolute(options.repo) ||
      typeof options.betterleaks !== "string" ||
      !path.isAbsolute(options.betterleaks)
    ) {
      fail("invalid_options");
    }
    const approvals = binaryApprovals(options.binaryApprovals);
    options = { ...options, repo: await realpath(options.repo) };
    cwd = await mkdtemp(path.join(tmpdir(), "zuma-secret-scan-"));
    await writeFile(path.join(cwd, "git-global.conf"), "", { mode: 0o600 });
    await writeFile(path.join(cwd, "git-system.conf"), "", { mode: 0o600 });
    const declaredGit = path.join(options.repo, ".git");
    if (
      !(await noRedirect(declaredGit, cwd, checkpoint)).isDirectory() ||
      !(await noRedirect(path.join(declaredGit, "config"), cwd, checkpoint)).isFile()
    ) {
      fail("invalid_repository_layout");
    }
    selectedIndex = await effectiveIndex(
      options.repo,
      options.indexFile === undefined ? process.env.GIT_INDEX_FILE : options.indexFile,
      cwd,
      checkpoint,
    );
    const config = await call(
      options.git ?? "git",
      [
        "config",
        "--file",
        path.join(declaredGit, "config"),
        "--no-includes",
        "--name-only",
        "--get-regexp",
        "^(include\\.|includeif\\.|extensions\\.partialclone$|remote\\..*\\.promisor$|core\\.alternaterefscommand$)",
      ],
      undefined,
      options.gitTimeoutMs ?? 10000,
    );
    if (config.status === 0) {
      fail("unsupported_repository_configuration");
    }
    if (config.status !== 1 || config.stderr.length) {
      fail("git_error");
    }
    const objects = path.join(declaredGit, "objects");
    const objectSnapshot = await inspectObjects(objects, cwd, checkpoint, options.inspectionLimits);
    const gitDir = await realpath(
      utf8.decode(await git(["rev-parse", "--absolute-git-dir"])).trim(),
    );
    const common = utf8.decode(await git(["rev-parse", "--git-common-dir"])).trim();
    const commonDir = await realpath(path.resolve(options.repo, common));
    const top = await realpath(utf8.decode(await git(["rev-parse", "--show-toplevel"])).trim());
    if (
      top !== options.repo ||
      !inside(options.repo, gitDir) ||
      gitDir !== (await realpath(path.join(options.repo, ".git"))) ||
      commonDir !== gitDir ||
      !inside(gitDir, await realpath(path.join(commonDir, "objects")))
    ) {
      fail("invalid_repository_layout");
    }
    if (utf8.decode(await git(["rev-parse", "--is-inside-work-tree"])).trim() !== "true") {
      fail("invalid_repository");
    }
    result.phase = "integrity";
    scannerIdentity = await verifyScanner(
      options.betterleaks,
      options.betterleaksSha256 ?? process.env.BETTERLEAKS_SHA256,
      cwd,
      checkpoint,
    );
    result.phase = "version";
    const version = await call(options.betterleaks, ["version"], undefined, 10000);
    if (
      version.status !== 0 ||
      version.stderr.length ||
      utf8.decode(version.stdout).trim() !== SELFTEST.version
    ) {
      fail("wrong_scanner_version");
    }

    const analyze = async (data, requiredRule) => {
      const scan = await call(
        options.betterleaks,
        [
          "stdin",
          "--validation=false",
          "--redact=100",
          "--exit-code=10",
          "--ignore-gitleaks-allow=true",
          "--unsafe-auto-load-config=false",
          "--max-target-megabytes=0",
          "--no-banner",
          "--no-color",
          "--log-level=error",
          "--report-format=json",
          "--report-path=-",
        ],
        data,
        options.scanTimeoutMs ?? 15000,
        true,
      );
      if (scan.stderr.length) {
        fail("scanner_diagnostic");
      }
      if (![0, 10].includes(scan.status)) {
        fail("scanner_error");
      }
      const count = parseFindings(scan.stdout, requiredRule);
      if ((scan.status === 0 && count !== 0) || (scan.status === 10 && count === 0)) {
        fail("scanner_exit_mismatch");
      }
      return count;
    };
    result.phase = "selftest_positive";
    if ((await analyze(scannerCanary(), SELFTEST.rule)) < 1) {
      fail("canary_not_detected");
    }
    result.phase = "selftest_clean";
    if ((await analyze(Buffer.from("// Zuma clean synthetic control\n"))) !== 0) {
      fail("clean_control_detected");
    }

    result.phase = "index";
    const snapshot = await git(["ls-files", "--stage", "--full-name", "-z"]);
    await recheckIndex(selectedIndex, cwd, checkpoint);
    const entries = utf8.decode(snapshot).split("\0");
    if (entries.pop() !== "" || entries.length > 1000) {
      fail(entries.length > 1000 ? "entry_limit" : "incomplete_index");
    }
    result.entries = entries.length;
    const unique = new Map();
    for (const [index, entry] of entries.entries()) {
      result.entry = index + 1;
      const match = /^([0-7]{6}) ([a-f0-9]{40}|[a-f0-9]{64}) ([0-3])\t([\s\S]+)$/.exec(entry);
      if (!match) {
        fail("invalid_index_entry");
      }
      if (match[3] !== "0") {
        fail("unmerged_index");
      }
      if (!["100644", "100755"].includes(match[1])) {
        fail("unsupported_index_mode");
      }
      if (!unique.has(match[2])) {
        unique.set(match[2], []);
      }
      unique.get(match[2]).push({ index: result.entry, path: match[4] });
    }
    result.entry = null;
    const oids = [...unique.keys()];
    let sizes = [];
    if (oids.length) {
      result.phase = "metadata";
      const lines = utf8
        .decode(
          await git(
            ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
            Buffer.from(oids.join("\n") + "\n"),
          ),
        )
        .split("\n");
      if (lines.pop() !== "" || lines.length !== oids.length) {
        fail("incomplete_metadata");
      }
      sizes = lines.map((line, index) => {
        const match = /^([a-f0-9]+) blob ([0-9]+)$/.exec(line);
        if (!match || match[1] !== oids[index]) {
          fail("invalid_blob_metadata");
        }
        const size = Number(match[2]);
        if (!Number.isSafeInteger(size) || size > BLOB_LIMIT) {
          fail("blob_size_limit");
        }
        return size;
      });
      if (sizes.reduce((sum, size) => sum + size, 0) > TOTAL_LIMIT) {
        fail("total_size_limit");
      }
    }
    for (const [index, oid] of oids.entries()) {
      checkpoint();
      const references = unique.get(oid);
      result.entry = references[0].index;
      result.phase = "blob";
      const data = await git(["cat-file", "blob", oid]);
      if (data.length !== sizes[index]) {
        fail("incomplete_blob");
      }
      const digest = createHash(oid.length === 40 ? "sha1" : "sha256")
        .update(Buffer.from("blob " + data.length + "\0"))
        .update(data)
        .digest("hex");
      if (digest !== oid) {
        fail("blob_hash_mismatch");
      }
      let text = true;
      try {
        utf8.decode(data);
      } catch {
        text = false;
      }
      if (
        !text ||
        data.some((byte) => (byte < 32 && ![9, 10, 13].includes(byte)) || byte === 127)
      ) {
        const type = binaryType(data);
        if (!type) {
          fail(text ? "unsupported_binary" : "unsupported_encoding");
        }
        result.phase = "binary_policy";
        const sha256 = createHash("sha256").update(data).digest("hex");
        for (const reference of references) {
          result.entry = reference.index;
          const approval = approvals.get(reference.path);
          if (
            !approval ||
            approval.blob !== oid ||
            approval.sha256 !== sha256 ||
            approval.type !== type
          ) {
            fail("binary_not_approved");
          }
        }
        result.approvedBinaryFiles += references.length;
        result.approvedBinaryBlobs += 1;
        result.approvedBinaryBytes += data.length;
        continue;
      }
      result.phase = "scanner";
      const count = await analyze(data);
      result.blobs += 1;
      result.bytes += data.length;
      result.findings += count;
    }
    result.entry = null;
    result.phase = "index_recheck";
    if (!(await git(["ls-files", "--stage", "--full-name", "-z"])).equals(snapshot)) {
      fail("index_changed");
    }
    await recheckIndex(selectedIndex, cwd, checkpoint);
    result.phase = "object_store_recheck";
    if (
      (await inspectObjects(objects, cwd, checkpoint, options.inspectionLimits)) !== objectSnapshot
    ) {
      fail("object_store_changed");
    }
    await sameScanner(options.betterleaks, scannerIdentity, cwd, checkpoint);
    result.phase = "index_recheck";
    await recheckIndex(selectedIndex, cwd, checkpoint);
    checkpoint();
    result.code = result.findings ? 1 : 0;
    result.reason = result.findings
      ? "findings"
      : result.approvedBinaryBlobs
        ? "clean_with_approved_binaries"
        : "clean";
  } catch (error) {
    result.reason = error instanceof Block ? error.reason : "internal_error";
    if (error instanceof Block && error.details) {
      result.failureDetails = error.details;
    }
  } finally {
    if (cwd) {
      try {
        for (const name of ["git-global.conf", "git-system.conf"]) {
          try {
            await unlink(path.join(cwd, name));
          } catch (error) {
            if (error.code !== "ENOENT") {
              throw error;
            }
          }
        }
        await rmdir(cwd);
      } catch {
        result.code = 2;
        result.reason = "cleanup_error";
      }
    }
  }
  return { ...result, elapsedMs: Math.round(performance.now() - start) };
}

// La CLI se limita al proyecto donde está instalada; no acepta otro repositorio.
export async function runCli(args = process.argv.slice(2), signal) {
  try {
    if (args.length !== 0 && (args.length !== 2 || args[0] !== "--betterleaks")) {
      fail("invalid_cli_options");
    }
    const betterleaks = args.length ? args[1] : process.env.BETTERLEAKS_BIN;
    if (typeof betterleaks !== "string" || !path.isAbsolute(betterleaks)) {
      fail("invalid_cli_options");
    }
    const approvals = await loadApprovedBinaries();
    return await scanIndex({
      repo: PROJECT_ROOT,
      betterleaks,
      binaryApprovals: approvals,
      signal,
      betterleaksSha256: process.env.BETTERLEAKS_SHA256,
    });
  } catch (error) {
    return {
      code: 2,
      reason: error instanceof Block ? error.reason : "internal_error",
      phase: "configuration",
    };
  }
}

if (typeof import.meta.main !== "boolean" || import.meta.main) {
  process.exitCode = 2;
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  const result =
    typeof import.meta.main !== "boolean"
      ? { code: 2, reason: "unsupported_runtime", phase: "configuration" }
      : await runCli(process.argv.slice(2), controller.signal);
  try {
    await disposeRuntime();
  } catch {
    result.code = 2;
    result.reason = "cleanup_error";
  }
  process.stdout.on("error", () => {
    process.exitCode = 2;
  });
  await new Promise((resolve) => {
    process.stdout.write(JSON.stringify(result) + "\n", (error) => {
      process.exitCode = error ? 2 : result.code;
      resolve();
    });
  });
}
