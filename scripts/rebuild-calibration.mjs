// Deliberately not part of the daily data refresh. Review the diff before publishing.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import buildCalibration from "../assets/app.js";

const root = new URL("../", import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), "utf8"));
const target = new URL("config/calibration.json", root);
const previous = existsSync(target) ? read(target).version : 0;
const version = Number(process.argv[2]);
if (version !== previous + 1) {
  throw new Error(`请显式指定下一版：node scripts/rebuild-calibration.mjs ${previous + 1}`);
}

const benchmarks = read("config/benchmarks.json");
const { aliases } = read("config/model_aliases.json");
const data = {};
const sources = {};
for (const { id } of benchmarks) {
  const result = read(`data/${id}.json`);
  if (result.id !== id || result.status !== "ok" || !result.models?.length || !result.fetched_at) {
    throw new Error(`数据缺失或抓取失败，拒绝更新标尺：${id}`);
  }
  data[id] = result;
  sources[id] = result.fetched_at;
}
const snapshot = buildCalibration(benchmarks, data, aliases, version);
writeFileSync(target, JSON.stringify({ ...snapshot, sources }, null, 2) + "\n");
const splineCount = Object.values(snapshot.channels).filter((c) => c.spline?.knots?.length).length;
console.log(
  `已生成标尺 v${version}，共 ${Object.keys(snapshot.channels).length} 个通道` +
    `（${splineCount} 个 2 结平滑单调样条）、` +
    `${Object.keys(snapshot.effortPotential || {}).length} 个可靠档位势能`
);
