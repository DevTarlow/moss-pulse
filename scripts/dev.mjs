#!/usr/bin/env node
import path from "node:path";
import process from "node:process";
import { createSupervisor } from "./supervisor.mjs";

const root = path.resolve(import.meta.dirname, "..");
const bin = (name) => path.join(root, "node_modules", ".bin", name);

const dev = createSupervisor({ name: "dev", cwd: root });

dev.start("api", bin("tsx"), ["watch", "server/index.ts"], {
  MOSS_PULSE_PORT: process.env.MOSS_PULSE_PORT || "4174",
});
dev.start("web", bin("vite"), ["--host", "127.0.0.1"]);

console.log("[dev] api  http://127.0.0.1:4174");
console.log("[dev] web  http://127.0.0.1:4173");
