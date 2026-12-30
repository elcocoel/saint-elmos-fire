"""Made-up machines, one for every kind Fire knows: what each system would say of them, laid where this_machine.py reads.
``lay(monkeypatch, folder, name)`` makes ``this_machine.this()`` answer for that machine; ``KINDS`` names them all."""
from __future__ import annotations

from types import SimpleNamespace

from fire_engine import desktop_platform, this_machine

X64 = "fpu sse4_2 avx f16c fma avx2 bmi2"
ARM = "fp asimd fphp asimdhp asimddp"


def linux(chip, threads_of_cores, flags=X64, affinity=None, group=None, limits=None, **files):
    """``threads_of_cores``: for each core its processors. ``files``: more of /sys/devices, ``__`` for each /."""
    return {"system": "linux", "chip": chip, "cores": threads_of_cores, "flags": flags, "affinity": affinity, "group": group, "limits": limits or {}, "files": files}


def windows(chip, cores, has=("sse4_2", "avx", "avx2"), affinity=None, rate=None, translated=False):
    """``cores``: for each its efficiency class and its processors."""
    return {"system": "windows", "chip": chip, "cores": cores, "has": has, "affinity": affinity, "rate": rate, "translated": translated}


def mac(chip, *kinds, machine="arm64"):
    return {"system": "mac", "chip": chip, "kinds": kinds, "machine": machine}


def pairs(count):
    return [(2 * n, 2 * n + 1) for n in range(count)]


def singles(count, start=0):
    return [(start + n,) for n in range(count)]


KINDS = {
    "intel, two cores": linux("Intel(R) Core(TM) i5-7200U CPU @ 2.50GHz", [(0, 2), (1, 3)]),
    "intel, mixed, linux": linux("Intel(R) Core(TM) i7-1360P", pairs(4) + singles(8, 8), cpu_core__cpus="0-7", cpu_atom__cpus="8-15"),
    "intel, three kinds, linux": linux("Intel(R) Core(TM) Ultra 7 155H", pairs(6) + singles(10, 12), cpu_core__cpus="0-11", cpu_atom__cpus="12-19", cpu_lowpower__cpus="20-21"),
    "intel, mixed, windows": windows("Intel(R) Core(TM) Ultra 7 258V", [(1, p) for p in singles(4)] + [(0, p) for p in singles(4, 4)]),
    "intel, old": linux("Intel(R) Celeron(R) CPU N2840", singles(2), flags="fpu sse4_2"),
    "amd": linux("AMD Ryzen 7 7840U w/ Radeon 780M Graphics", pairs(8), **{f"system__cpu__cpu{n}__cpufreq__amd_pstate_prefcore_ranking": str(166 + n // 2 * 5) for n in range(16)}),
    "amd, compact cores": linux("AMD Ryzen 5 7540U w/ Radeon 740M Graphics", pairs(6), **{f"system__cpu__cpu{n}__cpufreq__amd_pstate_prefcore_ranking": "231" if n < 4 else "150" for n in range(12)}),
    "intel, two fast, windows": windows("12th Gen Intel(R) Core(TM) i5-1235U", [(1, p) for p in pairs(2)] + [(0, p) for p in singles(8, 4)]),
    "intel, two fast and four, linux": linux("12th Gen Intel(R) Core(TM) i3-1215U", pairs(2) + singles(4, 4), cpu_core__cpus="0-3", cpu_atom__cpus="4-7"),
    "intel, two fast, three kinds": linux("Intel(R) Core(TM) Ultra 5 125U", pairs(2) + singles(10, 4), cpu_core__cpus="0-3", cpu_atom__cpus="4-11", cpu_lowpower__cpus="12-13"),
    "amd, two cores, windows": windows("AMD EPYC 9V74 80-Core Processor", [(0, p) for p in pairs(2)]),
    "amd, more than 64": windows("AMD Ryzen Threadripper PRO 7995WX 96-Cores", [(0, p) for p in pairs(96)]),
    "apple": mac("Apple M2", ("Performance", 4), ("Efficiency", 4)),
    "apple, m5": mac("Apple M5 Max", ("Super", 6), ("Performance", 12)),
    "apple, intel": mac("Intel(R) Core(TM) i7-9750H CPU @ 2.60GHz", (None, 6), machine="x86_64"),
    "qualcomm, translated": windows("Snapdragon(R) X Elite - X1E80100 - Qualcomm(R) Oryon(TM) CPU", [(0, p) for p in singles(12)], has=("sse4_2", "avx", "avx2", "neon", "dotprod"), translated=True),
    "qualcomm, no dotprod": windows("Snapdragon (TM) 835 @ 2.21GHz", [(0, p) for p in singles(4)] + [(1, p) for p in singles(4, 4)], has=("sse4_2", "neon"), translated=True),
    "qualcomm, two kinds": windows("Snapdragon (TM) 8cx Gen 3 @ 3.0 GHz", [(0, p) for p in singles(4)] + [(1, p) for p in singles(4, 4)], has=("sse4_2", "avx", "avx2", "neon", "dotprod"), translated=True),
    "arm, linux": linux(None, singles(4), flags=ARM, **{f"system__cpu__cpu{n}__cpu_capacity": "1024" for n in range(4)}),
    "arm, mixed": linux(None, singles(8), flags=ARM, **{f"system__cpu__cpu{n}__cpu_capacity": "290" if n < 4 else "1024" for n in range(8)}),
    "container, some processors": linux("Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz", pairs(16), affinity=(4, 5, 6, 7)),
    "container, a share of time": linux("Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz", pairs(16), group="0::/a/b", limits={"a/cpu.max": "250000 100000", "a/b/cpu.max": "max 100000"}),
    "container, the older way": linux("Intel(R) Xeon(R) Platinum 8370C CPU @ 2.80GHz", pairs(16), group="5:cpu,cpuacct:/a", limits={"cpu,cpuacct/a/cpu.cfs_quota_us": "50000", "cpu,cpuacct/a/cpu.cfs_period_us": "100000"}),
    "windows, some processors": windows("Intel(R) Core(TM) i7-1360P", [(1, p) for p in pairs(4)] + [(0, p) for p in singles(8, 8)], affinity=(8, 9, 10, 11)),
    "windows, a job's limit": windows("AMD Ryzen 7 7840U w/ Radeon 780M Graphics", [(0, p) for p in pairs(8)], rate=(0x1 | 0x4, 2500)),
}


def record(kind, processors):
    """One core as GetLogicalProcessorInformationEx writes it."""
    groups = {}
    for processor in processors:
        groups[processor // 64] = groups.get(processor // 64, 0) | 1 << processor % 64
    masks = b"".join(mask.to_bytes(8, "little") + group.to_bytes(2, "little") + bytes(6) for group, mask in groups.items())
    return (0).to_bytes(4, "little") + (32 + len(masks)).to_bytes(4, "little") + bytes([len(processors) > 1, kind]) + bytes(20) + len(groups).to_bytes(2, "little") + masks


def lay(monkeypatch, folder, name) -> this_machine.Machine:
    it = KINDS[name]
    system = it["system"]
    monkeypatch.setattr(this_machine, "_system", lambda: system)
    monkeypatch.setattr(this_machine, "ROOT", folder)
    monkeypatch.setattr(this_machine, "_sysctl", lambda _name: "")
    monkeypatch.setattr(this_machine, "_allowed", lambda: it.get("affinity"))
    monkeypatch.setattr(this_machine, "_architecture", lambda: it.get("machine") and {"x86_64": "x64"}.get(it["machine"], it["machine"]) or ("arm64" if it.get("flags") == ARM else "x64"))
    if system == "linux":
        write = lambda path, text: ((folder / path).parent.mkdir(parents=True, exist_ok=True), (folder / path).write_text(text + "\n", encoding="utf-8"))  # noqa: E731
        head = f"vendor_id\t: {'AuthenticAMD' if 'AMD' in it['chip'] else 'GenuineIntel'}\nmodel name\t: {it['chip']}\nflags" if it["chip"] else "CPU implementer\t: 0x41\nFeatures"
        count = sum(map(len, it["cores"]))
        write("proc/cpuinfo", f"{head}\t\t: {it['flags']}\n\n" * count)
        for core, processors in enumerate(it["cores"]):
            for processor in processors:
                write(f"sys/devices/system/cpu/cpu{processor}/topology/core_id", str(core))
                write(f"sys/devices/system/cpu/cpu{processor}/topology/physical_package_id", "0")
        for path, text in it["files"].items():
            write(f"sys/devices/{path.replace('__', '/')}", text)
        if it["group"]:
            write("proc/self/cgroup", it["group"])
        for path, text in it["limits"].items():
            write(f"sys/fs/cgroup/{path}", text)
        monkeypatch.setattr(desktop_platform, "linux_chip", lambda: "Neoverse-N1")
    elif system == "windows":
        count = sum(len(processors) for _, processors in it["cores"])
        numbers = {this_machine._WINDOWS_INSTRUCTIONS[one] for one in it["has"]}
        monkeypatch.setattr(this_machine, "_windows", lambda: SimpleNamespace(
            cores=lambda: b"".join(record(*core) for core in it["cores"]), has=lambda number: number in numbers,
            allowed=lambda: it["affinity"], rate=lambda: it["rate"], translated=lambda: it["translated"]))
        monkeypatch.setattr(desktop_platform, "windows_chip", lambda: it["chip"])
    else:
        count = sum(cores for _, cores in it["kinds"])
        said = {"hw.nperflevels": str(len(it["kinds"])), "hw.physicalcpu": str(count), "machdep.cpu.brand_string": it["chip"],
                "machdep.cpu.features": "SSE4.2 AVX1.0 F16C FMA", "machdep.cpu.leaf7_features": "AVX2 BMI2", "hw.optional.arm.FEAT_DotProd": "1"}
        for level, (kind, cores) in enumerate(it["kinds"]):
            said |= {f"hw.perflevel{level}.name": kind or "", f"hw.perflevel{level}.physicalcpu": str(cores)}
        monkeypatch.setattr(this_machine, "_sysctl", lambda name: said.get(name, ""))
    monkeypatch.setattr(this_machine, "_processors", lambda: count)
    machine = this_machine.read()
    monkeypatch.setattr(this_machine, "this", lambda: machine)
    return machine
