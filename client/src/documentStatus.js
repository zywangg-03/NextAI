export const DOCUMENT_STATUS = {
  queued: { label: "等待处理", color: "default" },
  uploaded: { label: "已上传", color: "processing" },
  processing: { label: "正在处理", color: "processing" },
  parsing: { label: "正在解析 PDF", color: "processing" },
  splitting: { label: "正在分块", color: "processing" },
  embedding: { label: "正在生成向量", color: "processing" },
  ready: { label: "可以提问", color: "success" },
  failed: { label: "处理失败", color: "error" },
};

export function statusMeta(status) {
  return DOCUMENT_STATUS[String(status || "").toLowerCase()] || {
    label: status || "状态未知",
    color: "default",
  };
}

export function isDocumentPending(document) {
  return Boolean(document && !["ready", "failed"].includes(document.status));
}

export function progressPercent(progress) {
  const numericProgress = Number(progress);
  if (!Number.isFinite(numericProgress)) return 0;
  return Math.max(0, Math.min(100, Math.round(numericProgress)));
}
