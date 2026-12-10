-- Média ponderada das compras do mês (substitui última compra como fonte preferida).
ALTER TYPE "CmvCustoOrigem" ADD VALUE IF NOT EXISTS 'MEDIA_MES_LOJA';
ALTER TYPE "CmvCustoOrigem" ADD VALUE IF NOT EXISTS 'MEDIA_MES_GRUPO';
