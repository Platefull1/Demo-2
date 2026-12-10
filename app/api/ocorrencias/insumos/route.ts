export const dynamic = 'force-dynamic';

import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireOcorrenciasContext } from '@/lib/ocorrencias-auth';
import { getEffectiveUserIds } from '@/lib/effective-user';
import { dedupeInsumosByNome } from '@/lib/estoque-nome';
import { dedupeInsumosBySlug } from '@/lib/estoque-tenant';
import {
  rateLimitAllow,
  OPCOES_LIMIT,
  OPCOES_WINDOW_MS,
} from '@/lib/ocorrencias-rate-limit';

/**
 * GET /api/ocorrencias/insumos
 * Catálogo de estoque do tenant para "Faltou na loja" (fluxo isolado de registro).
 */
export async function GET() {
  const { ctx, error } = await requireOcorrenciasContext('ANY');
  if (error) return error;

  if (!rateLimitAllow(`insumos:${ctx.stackUserId}`, OPCOES_LIMIT, OPCOES_WINDOW_MS)) {
    return NextResponse.json({ error: 'Muitas tentativas. Aguarde um minuto.' }, { status: 429 });
  }

  try {
    const userIds = await getEffectiveUserIds(ctx.userId);
    let insumos = await prisma.estoqueInsumo.findMany({
      where: { userId: { in: userIds } },
      select: { id: true, nome: true, userId: true, insumoId: true, categoriaNome: true },
      orderBy: [{ categoriaId: 'asc' }, { nome: 'asc' }],
    });

    insumos = dedupeInsumosBySlug(insumos, ctx.userId);
    insumos = dedupeInsumosByNome(insumos, ctx.userId);

    return NextResponse.json({
      insumos: insumos
        .map((i) => ({
          id: i.id,
          nome: i.nome,
          categoria: i.categoriaNome,
        }))
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    });
  } catch (err) {
    console.error('[GET /api/ocorrencias/insumos]', err);
    return NextResponse.json({ error: 'Erro interno' }, { status: 500 });
  }
}
