/**
 * Run a simulated P205 against a running gateway, with a small office of staff
 * who punch in with fingerprint, card or face.
 *
 *   npm run sim -- --url ws://localhost:8088 --serial SIM-0001 --punch-every 20
 */
import { parseArgs } from "node:util";
import { P205Simulator } from "./p205-simulator.js";

const { values } = parseArgs({
  options: {
    url: { type: "string", default: `ws://localhost:${process.env.DEVICE_PORT ?? 8088}` },
    serial: { type: "string", default: "SIM-0001" },
    "keepalive-every": { type: "string", default: "10" },
    "punch-every": { type: "string", default: "0" },
  },
});

const sim = new P205Simulator({
  url: values.url!,
  serial: values.serial!,
  users: [
    { userId: "1", name: "Admin", privilege: "Administrator", password: "1234" },
    { userId: "101", name: "Rahim Uddin", fingers: [0, 1], card: "4021337" },
    { userId: "102", name: "Nusrat Jahan", face: true, fingers: [0] },
    { userId: "103", name: "মোঃ কামরুল হাসান", fingers: [0] },
    { userId: "104", name: "Farhana Akter", card: "4021338", face: true },
    { userId: "105", name: "Tanvir Ahmed", fingers: [0, 1], privilege: "Manager" },
    { userId: "106", name: "সুমাইয়া ইসলাম", face: true },
    { userId: "107", name: "Arif Hossain", card: "4021340" },
  ],
  onLog: (line) => console.log(`[device ${values.serial}] ${line}`),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const keepAliveMs = Number(values["keepalive-every"]) * 1000;
const punchMs = Number(values["punch-every"]) * 1000;
const staff = [...sim.users.values()].filter((u) => u.userId !== "1");
/** Alternate each person between arriving and leaving. */
const lastStatus = new Map<string, string>();

function nextPunch() {
  const user = staff[Math.floor(Math.random() * staff.length)]!;
  const action = user.face ? "FACE" : user.fingers?.length ? "FP" : "CD";
  const attendStat = lastStatus.get(user.userId) === "DutyOn" ? "DutyOff" : "DutyOn";
  lastStatus.set(user.userId, attendStat);
  return { user, action, attendStat };
}

for (;;) {
  const state = await sim.connect();
  if (state === "unreachable") {
    console.log("[device] server not reachable yet; retrying in 5s");
    await sleep(5_000);
    continue;
  }
  if (state === "rejected") {
    console.log(`[device] waiting for approval: open the admin interface and approve ${values.serial}. Retrying in 10s, like the real device.`);
    await sleep(10_000);
    continue;
  }
  let lastPunch = 0;
  while (sim.state === "online") {
    await sleep(Math.min(keepAliveMs, punchMs || keepAliveMs));
    if (sim.state !== "online") break;
    try {
      await sim.keepAlive();
      if (punchMs > 0 && Date.now() - lastPunch >= punchMs) {
        lastPunch = Date.now();
        const { user, action, attendStat } = nextPunch();
        const ack = await sim.punch(user.userId, { action, attendStat });
        console.log(`[device] ${user.name} punched (${action}, ${attendStat}) -> ${ack?.Result ?? "kept for later"}`);
      }
    } catch (err) {
      console.log(`[device] ${(err as Error).message}`);
    }
  }
  console.log("[device] disconnected; reconnecting in 10s");
  await sleep(10_000);
}
