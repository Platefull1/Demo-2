export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { requireBotAuth } from '@/lib/bot-auth';
import { informarCustosOrigem } from '@/transferencias/sessoes';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const authError = requireBotAuth(req);
  if (authError) return authError;

  const { id } = await params;
  const body = (await req.json().catch(() => ({}))) as {
    gerenteId?: string;
    custosEmOrdem?: number[];
    custosPorInsumo?: Record<string, number>;
  };
  if (!body.gerenteId) {
    return NextResponse.json({ error: 'gerenteId obrigatório' }, { status: 400 });
  }
  if (
    (!body.custosEmOrdem || body.custosEmOrdem.length === 0) &&
    (!body.custosPorInsumo || Object.keys(body.custosPorInsumo).length === 0)
  ) {
    return NextResponse.json(
      { error: 'Informe custosEmOrdem ou custosPorInsumo' },
      { status: 400 },
    );
  }

  try {
    const sessao = await informarCustosOrigem({
      sessaoId: id,
      gerenteId: body.gerenteId,
      custosEmOrdem: body.custosEmOrdem,
      custosPorInsumo: body.custosPorInsumo,
    });
    return NextResponse.json({ ok: true, sessao });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Falha' },
      { status: 400 },
    );
  }
}
