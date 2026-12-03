// Runs consecutive no-op turns through the controller's Rex runner and checks that the agent's
// Rex server is left as it was.
// Usage: node scripts/rex-soak.ts REX_SERVER [COUNT]
//   On the controller VM: sudo -u switchyard node /opt/switchyard/current/scripts/rex-soak.ts \
//     "$(jq -r .agentRexServer /etc/switchyard/config.json)"
import { setTimeout as sleep } from "node:timers/promises";
import { Rex } from "../src/rex.ts";

const [server, count = "100"] = process.argv.slice(2);
if (server === undefined) {
  console.error("Usage: node scripts/rex-soak.ts REX_SERVER [COUNT]");
  process.exit(2);
}
const rex = new Rex(server);
const before = await rex.sessions();
const started = Date.now();
for (let turn = 1; turn <= Number(count); turn++) {
  // Far above real turn IDs, so the directories can't collide.
  const id = 1_000_000_000 + Math.floor(started / 1000) * 1000 + turn;
  const { session, block } = await rex.start(
    id,
    { "prompt.md": "soak\n" },
    "cat prompt.md >output; echo $? >exit",
    () => {},
  );
  while (await rex.running(session, block)) await sleep(250);
  const files = await rex.collect(id, session, ["exit", "output"]);
  await rex.kill(session);
  if (files.exit?.trim() !== "0" || files.output !== "soak\n") {
    throw new Error(`Turn ${turn} returned ${JSON.stringify(files)}`);
  }
  if (turn % 10 === 0) console.log(`${turn} turns, ${Math.round((Date.now() - started) / 1000)} s`);
}
const after = await rex.sessions();
if (after.length !== before.length) {
  throw new Error(`Rex had ${before.length} sessions before and ${after.length} after`);
}
console.log(`${count} turns left Rex with the ${after.length} sessions it started with.`);
