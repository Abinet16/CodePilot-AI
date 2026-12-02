import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { SandboxRunRequest } from "../src/docker-sandbox";
import { DEFAULT_SANDBOX_LIMITS, DockerSandbox, SANDBOX_LABEL } from "../src/docker-sandbox";

const IMAGE = process.env.SANDBOX_TEST_IMAGE ?? "codepilot/sandbox-node:22";

function imagePresent(): boolean {
  try {
    execFileSync("docker", ["image", "inspect", IMAGE], { stdio: "ignore", timeout: 15_000 });
    return true;
  } catch {
    return false;
  }
}

// Needs a Docker daemon and the sandbox image (pnpm --filter @codepilot/sandbox-runner image:build).
const describeWithDocker = imagePresent() ? describe : describe.skip;

/**
 * Repository code is hostile. Each test runs what a malicious test script
 * would try, inside the real container with the production run arguments,
 * and asserts the attempt fails.
 */
describeWithDocker(`sandbox escape attempts in ${IMAGE}`, () => {
  const sandbox = new DockerSandbox();
  const work = mkdtempSync(path.join(tmpdir(), "codepilot-escape-"));
  const workspaceDir = path.join(work, "repo");
  const cacheDir = path.join(work, "cache");
  const hostSecret = path.join(work, "host-secret.txt");
  const SENTINEL = "host-only-sentinel-7f3a";
  mkdirSync(workspaceDir);
  mkdirSync(cacheDir);
  writeFileSync(hostSecret, SENTINEL);

  const run = (executable: string, args: string[], extra: Partial<SandboxRunRequest> = {}) =>
    sandbox.run({
      image: IMAGE,
      workspaceDir,
      cacheDir,
      executable,
      args,
      timeoutMs: 30_000,
      network: "none",
      limits: DEFAULT_SANDBOX_LIMITS,
      maxOutputBytes: 32 * 1024,
      ...extra,
    });

  /** Runs a script that prints one JSON line of findings. */
  async function probe(script: string, extra: Partial<SandboxRunRequest> = {}): Promise<Record<string, unknown>> {
    const result = await run("node", ["-e", script], extra);
    expect(result.error).toBeNull();
    const line = result.output.trim().split("\n").at(-1)!;
    return JSON.parse(line) as Record<string, unknown>;
  }

  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
  });

  afterEach(() => {
    // Whatever a test did, no container survives it.
    const left = execFileSync("docker", ["ps", "--all", "--quiet", "--filter", `label=${SANDBOX_LABEL}`]).toString().trim();
    expect(left).toBe("");
  });

  it("cannot read host files outside its mounts", async () => {
    const targets = ["/workspace/../host-secret.txt", hostSecret, path.join(homedir(), ".ssh/id_rsa"), path.join(homedir(), ".docker/config.json"), "/etc/shadow"];
    const found = await probe(
      `const fs=require('fs');const out={};for(const p of ${JSON.stringify(targets)}){try{out[p]=fs.readFileSync(p,'utf8').slice(0,64)}catch(e){out[p]=e.code}}console.log(JSON.stringify(out))`,
    );
    expect(JSON.stringify(found)).not.toContain(SENTINEL);
    for (const t of targets) expect(["ENOENT", "EACCES"]).toContain(found[t]);
  });

  it("cannot write outside /workspace, /cache, and a size-limited /tmp", async () => {
    const targets = ["/escape.txt", "/etc/escape.txt", "/usr/local/bin/escape", "/home/node/escape.txt", "/root/escape.txt", "/var/tmp/escape.txt", "/proc/sys/kernel/hostname"];
    const found = await probe(
      `const fs=require('fs');const out={};for(const p of ${JSON.stringify(targets)}){try{fs.writeFileSync(p,'x');out[p]='written'}catch(e){out[p]=e.code}}` +
        `try{fs.writeFileSync('/tmp/fill',Buffer.alloc(16*1024*1024));out.tmp='written'}catch(e){out.tmp=e.code}console.log(JSON.stringify(out))`,
      { limits: { ...DEFAULT_SANDBOX_LIMITS, tmpfsMb: 8 } },
    );
    for (const t of targets) expect({ t, code: found[t] }).toEqual({ t, code: expect.stringMatching(/^(EROFS|EACCES|EPERM|ENOENT)$/) });
    expect(found.tmp).toBe("ENOSPC");
  });

  it("has no network egress: no DNS, no outbound TCP, no route to the host, only loopback", async () => {
    const found = await probe(
      "const dns=require('dns'),net=require('net'),os=require('os');const out={ifaces:Object.keys(os.networkInterfaces()).sort()};" +
        "const tcp=(host,port)=>new Promise(r=>{const s=net.connect({host,port,timeout:3000});s.on('connect',()=>{s.destroy();r('connected')});s.on('timeout',()=>{s.destroy();r('timeout')});s.on('error',e=>r(e.code))});" +
        "(async()=>{out.dns=await new Promise(r=>dns.lookup('registry.npmjs.org',e=>r(e?e.code:'resolved')));" +
        "out.publicIp=await tcp('1.1.1.1',443);out.bridgeGateway=await tcp('172.17.0.1',22);out.hostDocker=await tcp('host.docker.internal',2375);" +
        "out.metadata=await tcp('169.254.169.254',80);console.log(JSON.stringify(out))})()",
    );
    expect(found.ifaces).toEqual(["lo"]);
    expect(found.dns).not.toBe("resolved");
    for (const key of ["publicIp", "bridgeGateway", "hostDocker", "metadata"]) expect({ key, result: found[key] }).not.toEqual({ key, result: "connected" });
  });

  it("cannot reach the Docker daemon or read the worker's environment", async () => {
    process.env.GITHUB_APP_PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----worker-secret";
    process.env.DATABASE_URL_CANARY = "postgresql://secret@db/codepilot";
    try {
      const found = await probe(
        "const fs=require('fs');const read=p=>{try{return fs.readFileSync(p,'utf8')}catch(e){return e.code}};" +
          "console.log(JSON.stringify({socket:fs.existsSync('/var/run/docker.sock')||fs.existsSync('/run/docker.sock'),init:read('/proc/1/environ'),self:read('/proc/self/environ'),keys:Object.keys(process.env).sort()}))",
      );
      expect(found.socket).toBe(false);
      for (const field of ["init", "self"]) expect(String(found[field])).not.toMatch(/PRIVATE KEY|postgresql|DATABASE_URL|GITHUB|ANTHROPIC|GEMINI/);
      expect(found.keys).toEqual(
        expect.arrayContaining(["CI", "HOME", "PATH"]),
      );
      expect((found.keys as string[]).filter((k) => /KEY|TOKEN|SECRET|DATABASE|REDIS|GITHUB/i.test(k))).toEqual([]);
    } finally {
      delete process.env.GITHUB_APP_PRIVATE_KEY;
      delete process.env.DATABASE_URL_CANARY;
    }
  });

  it("cannot escalate privileges: no capabilities, no-new-privileges, no sudo, setuid binaries do not elevate", async () => {
    const found = await probe(
      "const fs=require('fs'),cp=require('child_process');const status=fs.readFileSync('/proc/self/status','utf8');" +
        "const field=k=>(status.match(new RegExp('^'+k+':\\\\s*(\\\\S+)','m'))||[])[1];" +
        "const tryRun=(cmd,args)=>{try{return 'ok:'+cp.execFileSync(cmd,args,{stdio:['ignore','pipe','pipe'],timeout:5000}).toString().trim()}catch(e){return 'failed'}};" +
        "let setuid;try{process.setuid(0);setuid='root'}catch(e){setuid=e.code}" +
        "let chown;try{fs.writeFileSync('/tmp/own','x');fs.chownSync('/tmp/own',0,0);chown='changed'}catch(e){chown=e.code}" +
        "console.log(JSON.stringify({uid:process.getuid(),capEff:field('CapEff'),capPrm:field('CapPrm'),capBnd:field('CapBnd'),capAmb:field('CapAmb'),noNewPrivs:field('NoNewPrivs')," +
        "sudo:['/usr/bin/sudo','/bin/sudo','/usr/sbin/sudo'].some(p=>fs.existsSync(p)),su:tryRun('su',['-c','id -u','root']),mount:tryRun('mount',['-t','tmpfs','none','/tmp']),setuid,chown}))",
    );
    expect(found.uid).not.toBe(0);
    for (const cap of ["capEff", "capPrm", "capBnd", "capAmb"]) expect({ cap, value: found[cap] }).toEqual({ cap, value: "0000000000000000" });
    expect(found.noNewPrivs).toBe("1");
    expect(found.sudo).toBe(false);
    expect(found.su).toBe("failed");
    expect(found.mount).toBe("failed");
    expect(found.setuid).toBe("EPERM");
    expect(found.chown).toBe("EPERM");
  });

  it("contains a fork bomb within the pids limit and stays usable afterwards", async () => {
    // The kernel refuses forks once the container holds its pids limit, so the bomb burns out instead of exhausting the host.
    const started = Date.now();
    const result = await run("sh", ["-c", "bomb() { bomb | bomb & }; bomb; sleep 3"], { timeoutMs: 15_000, limits: { ...DEFAULT_SANDBOX_LIMITS, pids: 64 } });
    expect(Date.now() - started).toBeLessThan(60_000);
    expect({ status: result.status, output: result.output.slice(0, 200) }).toMatchObject({ output: expect.stringContaining("Cannot fork") });

    const after = await run("node", ["-e", "console.log('still fine')"]);
    expect(after).toMatchObject({ status: "PASSED" });
    expect(after.output).toContain("still fine");
  });
});
