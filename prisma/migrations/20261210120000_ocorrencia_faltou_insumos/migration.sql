-- AlterTable
ALTER TABLE "ocorrencias" ADD COLUMN IF NOT EXISTS "faltouInsumoIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ocorrencias" ADD COLUMN IF NOT EXISTS "faltouInsumoNomes" TEXT[] DEFAULT ARRAY[]::TEXT[];
