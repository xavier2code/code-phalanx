-- 平台级依赖下载地址映射：独立于白名单，仅描述根地址到国内镜像的替换关系。
CREATE TABLE dependency_mirrors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  source_url text NOT NULL,
  mirror_url text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  note text,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX dependency_mirrors_source_url_unique ON dependency_mirrors (source_url);
