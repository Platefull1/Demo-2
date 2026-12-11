-- Origens da regra única de custo médio (COMPRA_LOJA / MANUAL_TRAVADO).
-- Valores legados (PLANILHA, OUTRA_LOJA, …) permanecem no enum para histórico.
ALTER TYPE "CmvCustoOrigem" ADD VALUE IF NOT EXISTS 'COMPRA_LOJA';
ALTER TYPE "CmvCustoOrigem" ADD VALUE IF NOT EXISTS 'MANUAL_TRAVADO';
