export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { requireCmvRealAccess, resolveCmvRealStoreFilter } from '@/lib/nfe/tenant';
import { P } from '@/lib/rh-permissions';
import {
  lojaPermiteValoresManuais,
  montarFechamento,
  parseAjustes,
  parseRefeicoes,
  parseValoresManuais,
  type AjusteFechamento,
  type RefeicaoFuncionario,
  type ValoresManuaisFechamento,
} from '@/lib/nfe/fechamento';
import { CMV_STORE_SLUGS, competenciaAnterior, storeLabel } from '@/lib/nfe/lojas';
import { exportarFechamentoXlsx } from '@/lib/nfe/exportar-fechamento';
import {
  parseVendaMesDetalhe,
  vendaMesEfetiva,
  type AjusteVendaMes,
  type VendaMesDetalhe,
} from '@/lib/cmv-real/venda-liquida';
import { ultimaSyncAutoPorLoja } from '@/lib/cmv-real/sync-vendas-auto';
import { randomUUID } from 'crypto';

function decimal(n: number): Prisma.Decimal {
  return new Prisma.Decimal(n);
}

/** GET /api/cmv-real/fechamento?storeSlug=&competencia=&export=xlsx */
export async function GET(req: NextRequest) {
  const { tenant, error } = await requireCmvRealAccess(P.CMV_REAL_VISUALIZAR);
  if (error) return error;

  const sp = req.nextUrl.searchParams;
  const storeSlug = sp.get('storeSlug');
  const competencia = sp.get('competencia');
  const exportXlsx = sp.get('export') === 'xlsx';

  if (!storeSlug || !competencia) {
    return NextResponse.json(
      { error: 'storeSlug e competencia obrigatórios' },
      { status: 400 },
    );
  }

  const filter = resolveCmvRealStoreFilter(tenant, storeSlug);
  if (filter !== null && !filter.includes(storeSlug)) {
    return NextResponse.json({ error: 'Sem acesso a esta loja' }, { status: 403 });
  }

  const data = await montarFechamento({
    tenantUserId: tenant.tenantUserId,
    storeSlug,
    competencia,
  });

  if (exportXlsx) {
    const buf = exportarFechamentoXlsx({
      storeSlug,
      competencia,
      status: data.fechamento.status,
      linhas: data.linhas,
      vendaMes: data.totais.vendaMes,
      vendaMesDetalhe: parseVendaMesDetalhe(data.fechamento.vendaMesDetalhe),
      ajustes: parseAjustes(data.fechamento.ajustes),
      cmvMp: data.totais.cmvMp,
      cmvEmbalagens: data.totais.cmvEmbalagens,
      cmvBebidas: data.totais.cmvBebidas,
      cmvTotal: data.totais.cmvTotal,
      semEstoqueFinal: data.totais.semEstoqueFinal,
      pendencias: data.pendencias,
      transferencias: data.transferencias,
    });
    const filename = `cmv-${storeSlug}-${competencia}.xlsx`;
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        'Content-Type':
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  }

  const { getRhContext } = await import('@/lib/rh-auth');
  const ctx = await getRhContext();
  const ultimaSyncAuto = await ultimaSyncAutoPorLoja({
    tenantUserId: tenant.tenantUserId,
    storeSlug,
  });

  return NextResponse.json({
    ok: true,
    storeLabel: storeLabel(storeSlug),
    allowedStoreSlugs: tenant.allowedStoreSlugs ?? CMV_STORE_SLUGS,
    lojaTravada: !tenant.isAdmin && tenant.allowedStoreSlugs != null,
    canFechar:
      tenant.isAdmin || (ctx?.hasPermission(P.CMV_REAL_FECHAMENTO) ?? false),
    canReabrir:
      tenant.isAdmin || (ctx?.hasPermission(P.CMV_REAL_REABRIR) ?? false),
    canLancamentos:
      tenant.isAdmin || (ctx?.hasPermission(P.CMV_REAL_LANCAMENTOS) ?? false),
    ultimaSyncAuto,
    fechamento: {
      id: data.fechamento.id,
      status: data.fechamento.status,
      vendaMes:
        data.fechamento.vendaMes != null
          ? Number(data.fechamento.vendaMes)
          : null,
      vendaMesOrigem: data.fechamento.vendaMesOrigem,
      vendaMesDetalhe: parseVendaMesDetalhe(data.fechamento.vendaMesDetalhe),
      ajustes: parseAjustes(data.fechamento.ajustes),
      /** Legado JSON no fechamento — preferir `refeicoesSaipos` */
      refeicoes: parseRefeicoes(data.fechamento.refeicoesFuncionarios),
      contagemId: data.fechamento.contagemId,
      fechadoEm: data.fechamento.fechadoEm,
      valoresManuais: data.valoresManuais,
    },
    canEditarManuais: lojaPermiteValoresManuais(storeSlug),
    refeicoesSaipos: data.refeicoes,
    linhas: data.linhas,
    alertasTransferencia: data.alertasTransferencia,
    pendencias: data.pendencias,
    secoesSemSaldoFinal: data.secoesSemSaldoFinal,
    orfaosCatalogoCount: data.orfaosCatalogoCount,
    totais: data.totais,
  });
}

/**
 * PATCH /api/cmv-real/fechamento
 * body.action:
 *  - set_venda { storeSlug, competencia, vendaMes }
 *  - usar_venda_saipos { storeSlug, competencia, vendaMesSaipos? }
 *  - set_ajuste_venda { storeSlug, competencia, valor, motivo } — ajuste sobre líquida Saipos
 *  - clear_ajuste_venda { storeSlug, competencia }
 *  - add_ajuste { storeSlug, competencia, secao, descricao, valor }
 *  - remove_ajuste { storeSlug, competencia, ajusteId }
 *  - set_refeicoes { storeSlug, competencia, refeicoes }
 *  - set_valores_manuais { storeSlug, competencia, campo, valor }
 *      campo: cmvMp | cmvEmbalagens | cmvBebidas
 *  - set_saldo_produto { storeSlug, competencia, estoqueInsumoId, alvoCusto, qtdFinal, custoMedio? }
 *  - fechar { storeSlug, competencia }
 *  - reabrir { storeSlug, competencia }
 */
export async function PATCH(req: NextRequest) {
  const body = (await req.json()) as {
    action?: string;
    storeSlug?: string;
    competencia?: string;
    vendaMes?: number | null;
    vendaMesSaipos?: number;
    motivo?: string;
    /** Alias de motivo no set_custo_saldo / set_saldo_produto (MANUAL_TRAVADO). */
    custoOrigemDetalhe?: string;
    secao?: AjusteFechamento['secao'];
    descricao?: string;
    valor?: number;
    ajusteId?: string;
    refeicoes?: RefeicaoFuncionario[];
    estoqueInsumoId?: string;
    custoMedio?: number | null;
    qtdFinal?: number;
    /** 'inicial' = saldo do mês anterior; 'final' = saldo da competência atual */
    alvoCusto?: 'inicial' | 'final';
    campo?: keyof ValoresManuaisFechamento;
  };

  if (!body.action || !body.storeSlug || !body.competencia) {
    return NextResponse.json(
      { error: 'action, storeSlug e competencia obrigatórios' },
      { status: 400 },
    );
  }

  const perm =
    body.action === 'reabrir'
      ? P.CMV_REAL_REABRIR
      : P.CMV_REAL_FECHAMENTO;

  const { tenant, error } = await requireCmvRealAccess(perm, body.storeSlug);
  if (error) return error;

  const key = {
    userId_storeSlug_competencia: {
      userId: tenant.tenantUserId,
      storeSlug: body.storeSlug,
      competencia: body.competencia,
    },
  };

  let fechamento = await prisma.cmvFechamento.upsert({
    where: key,
    create: {
      userId: tenant.tenantUserId,
      storeSlug: body.storeSlug,
      competencia: body.competencia,
      status: 'ABERTO',
      ajustes: [],
      refeicoesFuncionarios: [],
    },
    update: {},
  });

  if (body.action === 'set_venda') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: {
        vendaMes:
          body.vendaMes == null ? null : decimal(Number(body.vendaMes)),
        vendaMesOrigem: 'MANUAL',
      },
    });
    return NextResponse.json({
      ok: true,
      vendaMes: fechamento.vendaMes != null ? Number(fechamento.vendaMes) : null,
      vendaMesOrigem: fechamento.vendaMesOrigem,
    });
  }

  if (body.action === 'usar_venda_saipos') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    const detalhe = parseVendaMesDetalhe(fechamento.vendaMesDetalhe);
    let valor: number | null = null;
    if (detalhe) {
      valor = vendaMesEfetiva(detalhe);
    } else if (
      body.vendaMesSaipos != null &&
      Number.isFinite(Number(body.vendaMesSaipos))
    ) {
      valor = Number(body.vendaMesSaipos);
    }
    if (valor == null) {
      return NextResponse.json(
        { error: 'Sincronize a Saipos antes (sem vendaMesDetalhe)' },
        { status: 400 },
      );
    }
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: {
        vendaMes: decimal(valor),
        vendaMesOrigem: 'SAIPOS',
      },
    });
    return NextResponse.json({
      ok: true,
      vendaMes: Number(fechamento.vendaMes),
      vendaMesOrigem: fechamento.vendaMesOrigem,
      vendaMesDetalhe: parseVendaMesDetalhe(fechamento.vendaMesDetalhe),
    });
  }

  if (body.action === 'set_ajuste_venda') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    const detalhe = parseVendaMesDetalhe(fechamento.vendaMesDetalhe);
    if (!detalhe) {
      return NextResponse.json(
        { error: 'Sincronize a Saipos antes de ajustar a venda' },
        { status: 400 },
      );
    }
    if (body.valor == null || !Number.isFinite(Number(body.valor))) {
      return NextResponse.json({ error: 'valor obrigatório' }, { status: 400 });
    }
    const motivo = String(body.motivo || '').trim();
    if (!motivo) {
      return NextResponse.json(
        { error: 'motivo obrigatório para ajuste de venda' },
        { status: 400 },
      );
    }
    const ajusteVenda: AjusteVendaMes = {
      valor: Number(body.valor),
      motivo,
      criadoPorId: tenant.actorUserId,
      criadoEm: new Date().toISOString(),
    };
    const next: VendaMesDetalhe = { ...detalhe, ajusteVenda };
    const efetiva = vendaMesEfetiva(next)!;
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: {
        vendaMesDetalhe: next as unknown as Prisma.InputJsonValue,
        vendaMes: decimal(efetiva),
        vendaMesOrigem: 'SAIPOS',
      },
    });
    return NextResponse.json({
      ok: true,
      vendaMes: Number(fechamento.vendaMes),
      vendaMesOrigem: fechamento.vendaMesOrigem,
      vendaMesDetalhe: parseVendaMesDetalhe(fechamento.vendaMesDetalhe),
    });
  }

  if (body.action === 'clear_ajuste_venda') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    const detalhe = parseVendaMesDetalhe(fechamento.vendaMesDetalhe);
    if (!detalhe) {
      return NextResponse.json({ ok: true, vendaMesDetalhe: null });
    }
    const next: VendaMesDetalhe = { ...detalhe, ajusteVenda: null };
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: {
        vendaMesDetalhe: next as unknown as Prisma.InputJsonValue,
        vendaMes: decimal(next.vendaLiquida),
        vendaMesOrigem: 'SAIPOS',
      },
    });
    return NextResponse.json({
      ok: true,
      vendaMes: Number(fechamento.vendaMes),
      vendaMesOrigem: fechamento.vendaMesOrigem,
      vendaMesDetalhe: parseVendaMesDetalhe(fechamento.vendaMesDetalhe),
    });
  }

  if (body.action === 'add_ajuste') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    if (!body.secao || !body.descricao || body.valor == null) {
      return NextResponse.json(
        { error: 'secao, descricao e valor obrigatórios' },
        { status: 400 },
      );
    }
    const ajustes = parseAjustes(fechamento.ajustes);
    ajustes.push({
      id: randomUUID(),
      secao: body.secao,
      descricao: body.descricao,
      valor: Number(body.valor),
      criadoPorId: tenant.actorUserId,
      criadoEm: new Date().toISOString(),
    });
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: { ajustes },
    });
    return NextResponse.json({ ok: true, ajustes: parseAjustes(fechamento.ajustes) });
  }

  if (body.action === 'remove_ajuste') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    const ajustes = parseAjustes(fechamento.ajustes).filter(
      (a) => a.id !== body.ajusteId,
    );
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: { ajustes },
    });
    return NextResponse.json({ ok: true, ajustes });
  }

  if (body.action === 'set_refeicoes') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    const refeicoes = (body.refeicoes || []).map((r) => ({
      id: r.id || randomUUID(),
      descricao: r.descricao,
      valorVenda: Number(r.valorVenda),
    }));
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: { refeicoesFuncionarios: refeicoes },
    });
    return NextResponse.json({
      ok: true,
      refeicoes: parseRefeicoes(fechamento.refeicoesFuncionarios),
    });
  }

  if (body.action === 'fechar') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ ok: true, status: 'FECHADO' });
    }
    const snap = await montarFechamento({
      tenantUserId: tenant.tenantUserId,
      storeSlug: body.storeSlug,
      competencia: body.competencia,
    });
    // Grava valorMedio do fechamento no saldo do mês (herdado pelo mês seguinte).
    const detalheFechamento = `Valor medio fechamento ${body.competencia}`;
    await prisma.$transaction(
      snap.linhas.map((linha) =>
        prisma.cmvSaldoEstoque.updateMany({
          where: {
            userId: tenant.tenantUserId,
            storeSlug: body.storeSlug,
            competencia: body.competencia,
            estoqueInsumoId: linha.estoqueInsumoId,
          },
          data: {
            custoMedio: decimal(linha.valorMedio),
            custoOrigem: 'HERDADO_LOJA',
            custoOrigemDetalhe: detalheFechamento.slice(0, 240),
          },
        }),
      ),
    );
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: {
        status: 'FECHADO',
        fechadoEm: new Date(),
        fechadoPorId: tenant.actorUserId,
        snapshot: {
          totais: snap.totais,
          refeicoes: snap.refeicoes,
          pendencias: snap.pendencias,
          alertasTransferencia: snap.alertasTransferencia,
          linhasCount: snap.linhas.length,
          pctCmvMpBruto: snap.totais.pctCmvMpBruto,
          custoRefeicoes: snap.totais.custoRefeicoes,
          cmvMp: snap.totais.cmvMp,
          cmvEmbalagens: snap.totais.cmvEmbalagens,
          cmvBebidas: snap.totais.cmvBebidas,
          cmvTotal: snap.totais.cmvTotal,
        },
      },
    });
    return NextResponse.json({
      ok: true,
      status: fechamento.status,
      pendencias: snap.pendencias,
    });
  }

  if (body.action === 'reabrir') {
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: {
        status: 'ABERTO',
        fechadoEm: null,
        fechadoPorId: null,
        snapshot: Prisma.DbNull,
      },
    });
    return NextResponse.json({ ok: true, status: fechamento.status });
  }

  if (body.action === 'set_valores_manuais') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    if (!lojaPermiteValoresManuais(body.storeSlug)) {
      return NextResponse.json(
        { error: 'Esta loja não permite valores manuais' },
        { status: 403 },
      );
    }
    const campos: Array<keyof ValoresManuaisFechamento> = [
      'cmvMp',
      'cmvEmbalagens',
      'cmvBebidas',
    ];
    if (!body.campo || !campos.includes(body.campo)) {
      return NextResponse.json(
        { error: 'campo inválido (cmvMp|cmvEmbalagens|cmvBebidas)' },
        { status: 400 },
      );
    }
    const atual = parseValoresManuais(fechamento.valoresManuais);
    const raw = body.valor;
    const nextValor =
      raw == null || !Number.isFinite(Number(raw)) ? null : Number(raw);
    const next: ValoresManuaisFechamento = { ...atual, [body.campo]: nextValor };
    fechamento = await prisma.cmvFechamento.update({
      where: { id: fechamento.id },
      data: { valoresManuais: next },
    });
    return NextResponse.json({
      ok: true,
      valoresManuais: parseValoresManuais(fechamento.valoresManuais),
    });
  }

  if (body.action === 'set_custo_saldo') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    if (!body.estoqueInsumoId || body.custoMedio == null || !Number.isFinite(Number(body.custoMedio))) {
      return NextResponse.json(
        { error: 'estoqueInsumoId e custoMedio obrigatórios' },
        { status: 400 },
      );
    }
    const custo = Number(body.custoMedio);
    if (custo <= 0) {
      return NextResponse.json({ error: 'custoMedio deve ser > 0' }, { status: 400 });
    }
    const motivo = String(body.motivo ?? body.custoOrigemDetalhe ?? '').trim();
    if (!motivo) {
      return NextResponse.json(
        { error: 'motivo obrigatório para travar custo manual (MANUAL_TRAVADO)' },
        { status: 400 },
      );
    }
    const alvo = body.alvoCusto === 'final' ? 'final' : 'inicial';
    const competenciaSaldo =
      alvo === 'final'
        ? body.competencia
        : competenciaAnterior(body.competencia);

    const existing = await prisma.cmvSaldoEstoque.findUnique({
      where: {
        userId_storeSlug_competencia_estoqueInsumoId: {
          userId: tenant.tenantUserId,
          storeSlug: body.storeSlug,
          competencia: competenciaSaldo,
          estoqueInsumoId: body.estoqueInsumoId,
        },
      },
    });
    if (!existing) {
      return NextResponse.json(
        { error: 'Saldo não encontrado para atualizar o custo' },
        { status: 404 },
      );
    }
    const updated = await prisma.cmvSaldoEstoque.update({
      where: { id: existing.id },
      data: {
        custoMedio: decimal(custo),
        custoOrigem: 'MANUAL_TRAVADO',
        custoOrigemDetalhe: motivo.slice(0, 240),
      },
    });
    return NextResponse.json({
      ok: true,
      alvo,
      competenciaSaldo,
      estoqueInsumoId: updated.estoqueInsumoId,
      custoMedio: Number(updated.custoMedio),
      custoOrigem: updated.custoOrigem,
      custoOrigemDetalhe: updated.custoOrigemDetalhe,
    });
  }

  if (body.action === 'set_saldo_produto') {
    if (fechamento.status === 'FECHADO') {
      return NextResponse.json({ error: 'Competência fechada' }, { status: 400 });
    }
    if (!lojaPermiteValoresManuais(body.storeSlug)) {
      return NextResponse.json(
        { error: 'Esta loja não permite edição manual de estoque' },
        { status: 403 },
      );
    }
    if (!body.estoqueInsumoId || body.qtdFinal == null || !Number.isFinite(Number(body.qtdFinal))) {
      return NextResponse.json(
        { error: 'estoqueInsumoId e qtdFinal obrigatórios' },
        { status: 400 },
      );
    }
    const qtd = Number(body.qtdFinal);
    if (qtd < 0) {
      return NextResponse.json({ error: 'qtdFinal deve ser ≥ 0' }, { status: 400 });
    }
    const custoRaw = body.custoMedio;
    const custo =
      custoRaw == null || !Number.isFinite(Number(custoRaw))
        ? null
        : Number(custoRaw);
    if (custo != null && custo < 0) {
      return NextResponse.json({ error: 'custoMedio deve ser ≥ 0' }, { status: 400 });
    }

    const alvo = body.alvoCusto === 'inicial' ? 'inicial' : 'final';
    const competenciaSaldo =
      alvo === 'final'
        ? body.competencia
        : competenciaAnterior(body.competencia);

    const key = {
      userId_storeSlug_competencia_estoqueInsumoId: {
        userId: tenant.tenantUserId,
        storeSlug: body.storeSlug,
        competencia: competenciaSaldo,
        estoqueInsumoId: body.estoqueInsumoId,
      },
    };

    if (qtd === 0 && (custo == null || custo === 0)) {
      await prisma.cmvSaldoEstoque.deleteMany({
        where: {
          userId: tenant.tenantUserId,
          storeSlug: body.storeSlug,
          competencia: competenciaSaldo,
          estoqueInsumoId: body.estoqueInsumoId,
        },
      });
      return NextResponse.json({
        ok: true,
        deleted: true,
        alvo,
        competenciaSaldo,
        estoqueInsumoId: body.estoqueInsumoId,
      });
    }

    const motivoManual = String(
      body.motivo ?? body.custoOrigemDetalhe ?? 'Informado manualmente no fechamento',
    )
      .trim()
      .slice(0, 240);
    const updated = await prisma.cmvSaldoEstoque.upsert({
      where: key,
      create: {
        userId: tenant.tenantUserId,
        storeSlug: body.storeSlug,
        competencia: competenciaSaldo,
        estoqueInsumoId: body.estoqueInsumoId,
        qtdFinal: decimal(qtd),
        custoMedio: custo != null ? decimal(custo) : null,
        custoOrigem: custo != null && custo > 0 ? 'MANUAL_TRAVADO' : 'PENDENTE',
        custoOrigemDetalhe:
          custo != null && custo > 0 ? motivoManual : null,
        origem: 'MANUAL',
      },
      update: {
        qtdFinal: decimal(qtd),
        ...(custo != null
          ? {
              custoMedio: decimal(custo),
              custoOrigem:
                custo > 0 ? ('MANUAL_TRAVADO' as const) : ('PENDENTE' as const),
              custoOrigemDetalhe: custo > 0 ? motivoManual : null,
            }
          : {}),
        origem: 'MANUAL',
      },
    });
    return NextResponse.json({
      ok: true,
      alvo,
      competenciaSaldo,
      estoqueInsumoId: updated.estoqueInsumoId,
      qtdFinal: Number(updated.qtdFinal),
      custoMedio: updated.custoMedio != null ? Number(updated.custoMedio) : null,
    });
  }

  return NextResponse.json({ error: 'action inválida' }, { status: 400 });
}
