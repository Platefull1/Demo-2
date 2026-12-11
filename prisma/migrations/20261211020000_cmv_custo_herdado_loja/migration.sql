-- Custo herdado do fechamento anterior da mesma loja (sem compra no mês).
ALTER TYPE "CmvCustoOrigem" ADD VALUE IF NOT EXISTS 'HERDADO_LOJA';
