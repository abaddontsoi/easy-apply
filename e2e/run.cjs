const { spawnSync } = require("node:child_process");

const built = spawnSync("node scripts/build-extension.mjs", {
  stdio: "inherit",
  shell: true,
  env: process.env,
});
if (built.status !== 0) process.exit(built.status ?? 1);

for (const suite of ["setup", "desk", "extension"]) {
  const result = spawnSync("npx playwright test", {
    stdio: "inherit",
    shell: true,
    env: { ...process.env, E2E_SUITE: suite },
  });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
