-- Runs once, on the first start of an empty data volume (docker-entrypoint-initdb.d).
-- To re-run after editing: docker compose down -v && docker compose up -d

CREATE EXTENSION IF NOT EXISTS vector;

-- One row = one piece of a filing section, plus its embedding.
CREATE TABLE IF NOT EXISTS chunks (
  id          bigserial   PRIMARY KEY,
  ticker      text        NOT NULL,           -- e.g. 'AAPL'
  fiscal_year integer     NOT NULL,           -- fiscal, not calendar (Apple FY2024 ended 2024-09-28)
  form        text        NOT NULL,           -- e.g. '10-K'
  section     text        NOT NULL,           -- e.g. 'Item 7'
  texto       text        NOT NULL,           -- the chunk text
  -- 1536 = output size of OpenAI text-embedding-3-small. Must match the embedding model;
  -- pgvector rejects vectors of any other size. NULL until the chunk is embedded.
  embedding   vector(1536),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Filter by filing/section before (or instead of) vector search.
CREATE INDEX IF NOT EXISTS chunks_filing_idx ON chunks (ticker, fiscal_year, form, section);

-- No HNSW index yet: add it once there is data to search, e.g.
-- CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);
