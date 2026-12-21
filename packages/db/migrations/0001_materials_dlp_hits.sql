-- 材料 DLP：markitdown 转换后扫描密钥形态，命中明细（[{id,label,severity,count}]）存此列；
-- 原件不动，脱敏的是提供给模型的 Markdown。无命中为 NULL。
ALTER TABLE materials ADD COLUMN dlp_hits jsonb;
