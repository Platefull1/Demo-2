/**
 * Carrega compras da loja/mês para resolveCustoMedio.
 * Aceita qualquer client Prisma-like (scripts usam PrismaClient direto).
 */

import type { CompraParaCusto } from './resolve-custo-medio';

type PrismaLike = {
  cmvRealInsumoConfig: {
    findMany: (args: unknown) => Promise<
      Array<{ estoqueInsumoId: string; secao: string }>
    >;
  };
  cmvLancamento: {
    findMany: (args: unknown) => Promise<
      Array<{
        estoqueInsumoId: string;
        quantidade: unknown;
        valorTotal: unknown;
        tipo: string;
        nfeItem: {
          cfop: string | null;
          alertas: unknown;
          descricao: string | null;
          fatorConversao: unknown;
          quantidade: unknown;
          quantidadeConvertida: unknown;
          unidadeComercial: string | null;
          unidadeConvertida: string | null;
        } | null;
      }>
    >;
  };
};

export async function carregarComprasLojaParaCusto(
  prisma: PrismaLike,
  params: {
    tenantUserId: string;
    storeSlug: string;
    competencia: string;
    estoqueInsumoIds: string[];
  },
): Promise<Map<string, CompraParaCusto[]>> {
  const out = new Map<string, CompraParaCusto[]>();
  if (!params.estoqueInsumoIds.length) return out;

  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: {
      userId: params.tenantUserId,
      estoqueInsumoId: { in: params.estoqueInsumoIds },
      ativo: true,
    },
    select: { estoqueInsumoId: true, secao: true },
  });
  const secaoById = new Map(configs.map((c) => [c.estoqueInsumoId, c.secao]));

  const lancs = await prisma.cmvLancamento.findMany({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
      estoqueInsumoId: { in: params.estoqueInsumoIds },
      tipo: { in: ['COMPRA_NFE', 'COMPRA_MANUAL'] },
    },
    select: {
      estoqueInsumoId: true,
      quantidade: true,
      valorTotal: true,
      tipo: true,
      nfeItem: {
        select: {
          cfop: true,
          alertas: true,
          descricao: true,
          fatorConversao: true,
          quantidade: true,
          quantidadeConvertida: true,
          unidadeComercial: true,
          unidadeConvertida: true,
        },
      },
    },
  });

  for (const l of lancs) {
    const secaoRaw = secaoById.get(l.estoqueInsumoId);
    const secao =
      secaoRaw === 'MATERIA_PRIMA' ||
      secaoRaw === 'EMBALAGEM' ||
      secaoRaw === 'BEBIDA'
        ? secaoRaw
        : null;
    const compra: CompraParaCusto = {
      quantidade: Number(l.quantidade),
      valor: Number(l.valorTotal),
      tipo: l.tipo,
      cfop: l.nfeItem?.cfop ?? null,
      alertas: l.nfeItem?.alertas ?? null,
      nfe:
        l.tipo === 'COMPRA_NFE'
          ? {
              descricao: l.nfeItem?.descricao ?? null,
              fatorConversao:
                l.nfeItem?.fatorConversao != null
                  ? Number(l.nfeItem.fatorConversao)
                  : null,
              quantidadeNota:
                l.nfeItem?.quantidade != null ? Number(l.nfeItem.quantidade) : null,
              quantidadeConvertida:
                l.nfeItem?.quantidadeConvertida != null
                  ? Number(l.nfeItem.quantidadeConvertida)
                  : null,
              unidadeComercial: l.nfeItem?.unidadeComercial ?? null,
              unidadeConvertida: l.nfeItem?.unidadeConvertida ?? null,
              secao,
            }
          : null,
    };
    const arr = out.get(l.estoqueInsumoId) ?? [];
    arr.push(compra);
    out.set(l.estoqueInsumoId, arr);
  }
  return out;
}
