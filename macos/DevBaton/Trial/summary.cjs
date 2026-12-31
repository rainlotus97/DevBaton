"use strict";

const text = (v) => (typeof v === "string" ? v.trim() : "");
const pickModel = (v) => text(v && typeof v === "object" ? v.model : v);
const countChanged = (v) =>
  Array.isArray(v) ? v.length : typeof v === "number" && Number.isFinite(v) ? v : 0;

function summarizeTask(task) {
  const t = task && typeof task === "object" ? task : {};
  const r = t.result && typeof t.result === "object" ? t.result : {};
  const reported = pickModel(r.reported);
  const sent = pickModel(r.sent);
  const rev = r.review && typeof r.review === "object" ? r.review.status : r.review;
  return {
    id: text(t.id) || (typeof t.id === "number" && Number.isFinite(t.id) ? t.id : "unknown"),
    round: typeof t.round === "number" && Number.isFinite(t.round) ? t.round : 0,
    engine: text(t.engine) || "unknown",
    tree: text(r.tree) || "unknown",
    model: reported || sent || "unknown",
    source: reported ? "reported" : sent ? "configured" : "unknown",
    changed: countChanged(r.changed),
    review: text(rev) || "unknown",
  };
}

function summarize(tasks) {
  return Array.isArray(tasks) ? tasks.map(summarizeTask) : [];
}

module.exports = { summarize };
