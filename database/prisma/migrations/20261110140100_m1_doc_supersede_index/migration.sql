-- Align the "a document is superseded at most once" index with the Prisma schema (same semantics: NULLs are distinct).
DROP INDEX IF EXISTS documents_supersedes_once_key;
CREATE UNIQUE INDEX "documents_supersedes_id_key" ON "documents"("supersedes_id");
SELECT ucoex_apply_grants();
