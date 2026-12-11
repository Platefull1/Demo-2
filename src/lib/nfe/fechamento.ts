/**
 * Cálculo do fechamento CMV Real por produto / semana.
 *
 * Alinhado à planilha Calenzano:
 * - valorMedio = (ini×custoIni + comprasValor + transfRecValor) / (ini + comprasQtd + transfRecQtd)
 *   (denominador 0 → herda custoIni)
 * - consumoQtd = ini + compras + recebida − enviada − desperdício − final
 * - consumoValor = max(0, consumoQtd) × valorMedio
 * - Bonificação (5910/6910): qtd soma, valor = 0
 * - Consumo negativo (qtd) é zerado
 */

import { prisma } from '@/lib/prisma';
import { calcularCustoRefeicoes, cmvMpDeConsumo } from '@/lib/cmv-real/refeicoes';
import { quantidadeEValorDeCompra } from './bonificacao';
import { calcularConsumoDaLinha } from './calcular-linha-cmv';
import { semanaFromDataEntrada } from './dates';
import { competenciaAnterior, storeLabel } from './lojas';
import { notasListHref } from './notas-list-query';
import { pendenciasDocumentoTransferencia } from './transferencia-concilicao';
import { listarTransferencias } from './transferencia-documento';
import { conciliarTransferencias, type AlertaTransferencia } from './transferencias';

export type PendenciaFechamento = {
  tipo: string;
  mensagem: string;
  href?: string | null;
};

export type AjusteFechamento = {
  id: string;
  secao: 'MATERIA_PRIMA' | 'EMBALAGEM' | 'BEBIDA' | 'GERAL';
  descricao: string;
  valor: number;
  criadoPorId: string | null;
  criadoEm: string;
};

export type RefeicaoFuncionario = {
  id: string;
  descricao: string;
  valorVenda: number;
};

export type LinhaFechamento = {
  estoqueInsumoId: string;
  nome: string;
  secao: string;
  unidade: string;
  ordem: number;
  estoqueInicial: number;
  custoMedioInicial: number | null;
  custoOrigemInicial: string | null;
  custoOrigemDetalheInicial: string | null;
  comprasQtd: number;
  comprasValor: number;
  /** por semana 1–5 */
  comprasPorSemana: Record<1 | 2 | 3 | 4 | 5, { qtd: number; valor: number }>;
  transfEnviadaQtd: number;
  transfEnviadaValor: number;
  transfRecebidaQtd: number;
  transfRecebidaValor: number;
  desperdicioQtd: number;
  desperdicioValor: number;
  estoqueFinal: number;
  custoMedioFinal: number | null;
  custoOrigemFinal: string | null;
  custoOrigemDetalheFinal: string | null;
  /** Média ponderada da planilha (AG) — usada no CMV e gravada no fechar. */
  valorMedio: number;
  consumoQtd: number;
  consumoValor: number;
};

export type ResumoCmvSecao = {
  valor: number;
  pct: number | null;
};

function n(d: unknown): number {
  if (d == null) return 0;
  if (typeof d === 'number') return d;
  return Number(d);
}

function emptySemanas(): Record<1 | 2 | 3 | 4 | 5, { qtd: number; valor: number }> {
  return {
    1: { qtd: 0, valor: 0 },
    2: { qtd: 0, valor: 0 },
    3: { qtd: 0, valor: 0 },
    4: { qtd: 0, valor: 0 },
    5: { qtd: 0, valor: 0 },
  };
}

export async function garantirFechamentoAberto(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
}) {
  return prisma.cmvFechamento.upsert({
    where: {
      userId_storeSlug_competencia: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competencia,
      },
    },
    create: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
      status: 'ABERTO',
      ajustes: [],
      refeicoesFuncionarios: [],
      vendaMes: null,
      vendaMesOrigem: null,
    },
    update: {},
  });
}

export async function montarFechamento(params: {
  tenantUserId: string;
  storeSlug: string;
  competencia: string;
  /**
   * Somente leitura: não faz upsert de fechamento nem grava/recalcula custos
   * (`preencherCustosPendentesFechamento`). Usa os saldos já persistidos.
   * Exige fechamento já existente.
   */
  readOnly?: boolean;
}): Promise<{
  fechamento: Awaited<ReturnType<typeof garantirFechamentoAberto>>;
  linhas: LinhaFechamento[];
  alertasTransferencia: AlertaTransferencia[];
  pendencias: PendenciaFechamento[];
  transferencias: Awaited<ReturnType<typeof listarTransferencias>>;
  orfaosCatalogoCount: number;
  valoresManuais: ValoresManuaisFechamento;
  totais: {
    consumoValor: number;
    consumoMp: number;
    comprasValor: number;
    transfEnviadaValor: number;
    transfRecebidaValor: number;
    ajustesValor: number;
    vendaMes: number | null;
    pctCmvMpBruto: number | null;
    custoRefeicoes: number;
    /** CMV matéria-prima = consumo de MP. Refeições internas não abatem. */
    cmvMp: ResumoCmvSecao;
    cmvEmbalagens: ResumoCmvSecao;
    cmvBebidas: ResumoCmvSecao;
    cmvTotal: ResumoCmvSecao;
    /** true se algum CMV de seção veio de override manual */
    temManualCmv?: boolean;
    /** true quando não há saldo da competência (CMV = inicial + compras) */
    semEstoqueFinal: boolean;
    /** Itens com qtd>0 e custo PENDENTE (não valorizados no estoque). */
    semCustoPendentes: {
      count: number;
      valorNaoValorizado: number;
    };
    /** compras ÷ venda — ritmo do período, sem estoque inicial */
    ritmo: {
      materiaPrima: ResumoCmvSecao;
      embalagens: ResumoCmvSecao;
      bebidas: ResumoCmvSecao;
      total: ResumoCmvSecao;
    };
    refeicoesPorCategoria: Array<{
      categoria: string;
      quantidade: number;
      valorItens: number;
      custo: number;
    }>;
  };
  refeicoes: Array<{
    id: string;
    data: string;
    categoria: string;
    consumidor: string | null;
    formaPagamento: string | null;
    valorItens: number;
    origem: string;
    ignorada: boolean;
  }>;
  /** Seções onde há movimento mas o saldo final não foi registrado */
  secoesSemSaldoFinal: string[];
}> {
  const fechamento = params.readOnly
    ? await prisma.cmvFechamento.findUnique({
        where: {
          userId_storeSlug_competencia: {
            userId: params.tenantUserId,
            storeSlug: params.storeSlug,
            competencia: params.competencia,
          },
        },
      })
    : await garantirFechamentoAberto(params);
  if (!fechamento) {
    throw new Error(
      `Fechamento não encontrado${params.readOnly ? ' (readOnly)' : ''}: ${params.storeSlug} ${params.competencia}`,
    );
  }
  const ant = competenciaAnterior(params.competencia);

  const configs = await prisma.cmvRealInsumoConfig.findMany({
    where: { userId: params.tenantUserId, ativo: true },
    include: {
      estoqueInsumo: { select: { id: true, nome: true, insumoId: true } },
    },
    orderBy: [{ secao: 'asc' }, { ordem: 'asc' }],
  });
  const nomeById = new Map(
    configs.map((c) => [c.estoqueInsumoId, c.estoqueInsumo.nome] as const),
  );

  let [saldosIni, saldosFim, lancs] = await Promise.all([
    prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: ant,
      },
    }),
    prisma.cmvSaldoEstoque.findMany({
      where: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competencia,
      },
    }),
    prisma.cmvLancamento.findMany({
      where: {
        userId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competencia: params.competencia,
      },
      include: { nfeItem: { select: { cfop: true, alertas: true } } },
    }),
  ]);

  // Auto-preenche custo quando há quantidade e custo vazio/inválido (exceto readOnly).
  // importar-saldo é dinâmico para scripts read-only não puxarem a cadeia Stack Auth.
  let recFim: {
    atualizados: number;
    bloqueados: Array<{
      estoqueInsumoId: string;
      nome: string;
      custoAtual: number;
      custoNovo: number;
      detalhe: string | null;
    }>;
  } = {
    atualizados: 0,
    bloqueados: [],
  };
  if (!params.readOnly) {
    const { preencherCustosPendentesFechamento } = await import('./importar-saldo');
    const [, rec] = await Promise.all([
      preencherCustosPendentesFechamento({
        tenantUserId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competenciaSaldo: ant,
        itens: saldosIni.map((s) => ({
          estoqueInsumoId: s.estoqueInsumoId,
          nome: nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId,
          qtd: n(s.qtdFinal),
          custoMedio: s.custoMedio != null ? n(s.custoMedio) : null,
          custoOrigem: s.custoOrigem,
          custoOrigemDetalhe: s.custoOrigemDetalhe,
        })),
      }),
      preencherCustosPendentesFechamento({
        tenantUserId: params.tenantUserId,
        storeSlug: params.storeSlug,
        competenciaSaldo: params.competencia,
        recalcularExistentes: fechamento.status !== 'FECHADO',
        itens: saldosFim.map((s) => ({
          estoqueInsumoId: s.estoqueInsumoId,
          nome: nomeById.get(s.estoqueInsumoId) || s.estoqueInsumoId,
          qtd: n(s.qtdFinal),
          custoMedio: s.custoMedio != null ? n(s.custoMedio) : null,
          custoOrigem: s.custoOrigem,
          custoOrigemDetalhe: s.custoOrigemDetalhe,
        })),
      }),
    ]);
    recFim = rec;

    [saldosIni, saldosFim] = await Promise.all([
      prisma.cmvSaldoEstoque.findMany({
        where: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: ant,
        },
      }),
      prisma.cmvSaldoEstoque.findMany({
        where: {
          userId: params.tenantUserId,
          storeSlug: params.storeSlug,
          competencia: params.competencia,
        },
      }),
    ]);
  }

  const iniMap = new Map(saldosIni.map((s) => [s.estoqueInsumoId, s]));
  const fimMap = new Map(saldosFim.map((s) => [s.estoqueInsumoId, s]));

  const linhas: LinhaFechamento[] = configs.map((cfg) => {
    const id = cfg.estoqueInsumoId;
    const ini = iniMap.get(id);
    const fim = fimMap.get(id);
    const itemLancs = lancs.filter((l) => l.estoqueInsumoId === id);

    const comprasPorSemana = emptySemanas();
    let comprasQtd = 0;
    let comprasValor = 0;
    let transfEnviadaQtd = 0;
    let transfEnviadaValor = 0;
    let transfRecebidaQtd = 0;
    let transfRecebidaValor = 0;
    let desperdicioQtd = 0;
    let desperdicioValor = 0;

    for (const l of itemLancs) {
      const q = n(l.quantidade);
      const v = n(l.valorTotal);
      if (l.tipo === 'COMPRA_NFE' || l.tipo === 'COMPRA_MANUAL') {
        const compra = quantidadeEValorDeCompra({
          quantidade: q,
          valor: v,
          cfop: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.cfop : null,
          alertas: l.tipo === 'COMPRA_NFE' ? l.nfeItem?.alertas : null,
        });
        comprasQtd += compra.quantidade;
        comprasValor += compra.valor;
        const sem = semanaFromDataEntrada(l.data);
        comprasPorSemana[sem].qtd += compra.quantidade;
        comprasPorSemana[sem].valor += compra.valor;
      } else if (l.tipo === 'TRANSFERENCIA_SAIDA') {
        transfEnviadaQtd += q;
        transfEnviadaValor += v;
      } else if (l.tipo === 'TRANSFERENCIA_ENTRADA') {
        transfRecebidaQtd += q;
        transfRecebidaValor += v;
      } else if (l.tipo === 'DESPERDICIO') {
        desperdicioQtd += q;
        desperdicioValor += v;
      }
    }

    const estoqueInicial = n(ini?.qtdFinal);
    const estoqueFinal = n(fim?.qtdFinal);
    const custoMedioInicial = ini?.custoMedio != null ? n(ini.custoMedio) : null;
    const custoMedioFinal = fim?.custoMedio != null ? n(fim.custoMedio) : null;
    const custoOrigemInicial = ini?.custoOrigem ?? null;
    const custoOrigemFinal = fim?.custoOrigem ?? null;
    const custoOrigemDetalheInicial = ini?.custoOrigemDetalhe ?? null;
    const custoOrigemDetalheFinal = fim?.custoOrigemDetalhe ?? null;

    const { valorMedio, consumoQtd, consumoValor } = calcularConsumoDaLinha({
      estoqueInicial,
      custoMedioInicial,
      comprasQtd,
      comprasValor,
      transfRecebidaQtd,
      transfRecebidaValor,
      transfEnviadaQtd,
      desperdicioQtd,
      estoqueFinal,
    });

    return {
      estoqueInsumoId: id,
      nome: cfg.estoqueInsumo.nome,
      secao: cfg.secao,
      unidade: cfg.unidade,
      ordem: cfg.ordem,
      estoqueInicial,
      custoMedioInicial,
      custoOrigemInicial,
      custoOrigemDetalheInicial,
      comprasQtd,
      comprasValor,
      comprasPorSemana,
      transfEnviadaQtd,
      transfEnviadaValor,
      transfRecebidaQtd,
      transfRecebidaValor,
      desperdicioQtd,
      desperdicioValor,
      estoqueFinal,
      custoMedioFinal,
      custoOrigemFinal,
      custoOrigemDetalheFinal,
      valorMedio,
      consumoQtd,
      consumoValor,
    };
  });

  const alertasTransferencia = await conciliarTransferencias(params);

  const pendencias: PendenciaFechamento[] = [];
  for (const b of recFim.bloqueados) {
    const br = (n: number) =>
      n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
    pendencias.push({
      tipo: 'CUSTO_FORA_PADRAO',
      mensagem: `Custo fora do padrão: ${b.nome}. Atual R$ ${br(b.custoAtual)}, novo R$ ${br(b.custoNovo)}${b.detalhe ? ` (${b.detalhe})` : ''}. Confirme antes de gravar.`,
    });
  }
  const notasRev = await prisma.nfeNota.count({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
      status: 'EM_REVISAO',
    },
  });
  const [yStr, mStr] = params.competencia.split('-');
  const y = Number(yStr);
  const m = Number(mStr); // 1–12; Date.UTC month é 0-based → m = mês seguinte
  if (notasRev > 0) {
    pendencias.push({
      tipo: 'NOTA_REVISAO',
      mensagem: `${notasRev} nota(s) em revisão`,
      href: notasListHref({
        status: 'EM_REVISAO',
        storeSlug: params.storeSlug,
        mes: m,
        ano: y,
      }),
    });
  }
  for (const a of alertasTransferencia) {
    pendencias.push({
      tipo: 'TRANSFERENCIA_LANC',
      mensagem: a.mensagem,
      href: `/cmv-real/transferencias?competencia=${params.competencia}&storeSlug=${params.storeSlug}`,
    });
  }

  const docsTransf = await listarTransferencias({
    userId: params.tenantUserId,
    storeSlugs: [params.storeSlug],
    competencia: params.competencia,
  });
  for (const d of docsTransf) {
    const msgs = pendenciasDocumentoTransferencia({
      numeroDocumento: d.numeroDocumento,
      status: d.status,
      lojaOrigemLabel: storeLabel(d.lojaOrigem),
      lojaDestinoLabel: storeLabel(d.lojaDestino),
      lados: d.lados.map((l) => ({ tipo: l.tipo, rascunho: l.rascunho })),
      origem: d.origem,
    });
    for (const p of msgs) {
      pendencias.push({
        ...p,
        href: `/cmv-real/transferencias/${d.id}`,
      });
    }
  }

  if (!fimMap.size) {
    pendencias.push({
      tipo: 'ESTOQUE_FINAL',
      mensagem: 'Estoque final ainda não informado (contagem ou importação)',
    });
  }
  const custosPendentes = linhas.filter(
    (l) =>
      (l.estoqueInicial > 0 && l.custoOrigemInicial === 'PENDENTE') ||
      (l.estoqueFinal > 0 && l.custoOrigemFinal === 'PENDENTE'),
  );
  if (custosPendentes.length > 0) {
    pendencias.push({
      tipo: 'CUSTO',
      mensagem: `${custosPendentes.length} produto(s) com custo pendente (inicial ou final)`,
    });
  }

  const { listarOrfaosCmvCatalogo } = await import('./cmv-catalogo');
  const orfaosCatalogo = (
    await listarOrfaosCmvCatalogo({
      tenantUserId: params.tenantUserId,
      competenciaSaldo: competenciaAnterior(params.competencia),
      competenciasCompras: [params.competencia],
    })
  ).filter((o) => {
    const saldoLoja = o.qtdSaldoPorLoja[params.storeSlug] ?? 0;
    const comprasLoja = o.comprasValorPorLoja[params.storeSlug] ?? 0;
    return saldoLoja > 0 || comprasLoja > 0;
  });
  if (orfaosCatalogo.length > 0) {
    pendencias.push({
      tipo: 'ORFAO',
      mensagem: `${orfaosCatalogo.length} produto(s) com saldo ou compras fora do catálogo`,
      href: '/cmv-real/produtos?orfaos=1',
    });
  }

  // Detecta seções com movimento mas sem saldo final registrado (por seção, não global)
  const secoesSemSaldoFinal: string[] = [];
  for (const secao of ['MATERIA_PRIMA', 'EMBALAGEM', 'BEBIDA'] as const) {
    const linhasSecao = linhas.filter((l) => l.secao === secao);
    const comMovimento = linhasSecao.filter(
      (l) => l.estoqueInicial > 0 || l.comprasQtd > 0 || l.transfRecebidaQtd > 0,
    );
    if (
      comMovimento.length > 0 &&
      comMovimento.some((l) => !fimMap.has(l.estoqueInsumoId))
    ) {
      secoesSemSaldoFinal.push(secao);
    }
  }

  const ajustes = parseAjustes(fechamento.ajustes);
  const ajustesValor = ajustes.reduce((a, x) => a + x.valor, 0);

  // Aviso: API de Dados ~24h de atraso; sync definitivo a partir do dia 2 do mês seguinte
  // competencia 2026-10 → Date.UTC(2026, 10, 2) = 02/11/2026
  const syncDefinitivoApartir = new Date(Date.UTC(y, m, 2));
  const hoje = new Date();
  if (fechamento.status !== 'FECHADO') {
    pendencias.push({
      tipo: 'SAIPOS',
      mensagem: 'Dados da Saipos até ontem (API de Dados ~24h de atraso)',
    });
  }
  if (hoje < syncDefinitivoApartir) {
    const label = syncDefinitivoApartir.toLocaleDateString('pt-BR', {
      timeZone: 'UTC',
    });
    pendencias.push({
      tipo: 'REFEICOES_SYNC',
      mensagem: `Sync definitivo das refeições: rode a partir de ${label} (dia 2 do mês seguinte)`,
    });
  }

  const refeicaoRows = await prisma.cmvRefeicao.findMany({
    where: {
      userId: params.tenantUserId,
      storeSlug: params.storeSlug,
      competencia: params.competencia,
    },
    orderBy: [{ data: 'asc' }, { createdAt: 'asc' }],
  });

  const consumoValor = linhas.reduce((a, l) => a + l.consumoValor, 0);
  const consumoMp = linhas
    .filter((l) => l.secao === 'MATERIA_PRIMA')
    .reduce((a, l) => a + l.consumoValor, 0);
  const consumoEmb = linhas
    .filter((l) => l.secao === 'EMBALAGEM')
    .reduce((a, l) => a + l.consumoValor, 0);
  const consumoBeb = linhas
    .filter((l) => l.secao === 'BEBIDA')
    .reduce((a, l) => a + l.consumoValor, 0);
  const vendaMes = fechamento.vendaMes != null ? n(fechamento.vendaMes) : null;

  const calcRef =
    vendaMes != null && vendaMes > 0
      ? calcularCustoRefeicoes({
          consumoMp,
          vendaMes,
          refeicoes: refeicaoRows.map((r) => ({
            categoria: r.categoria,
            valorItens: n(r.valorItens),
            ignorada: r.ignorada,
          })),
        })
      : {
          pctCmvMpBruto: 0,
          porCategoria: [] as Array<{
            categoria: string;
            quantidade: number;
            valorItens: number;
            custo: number;
          }>,
          custoTotal: 0,
        };

  const pctOf = (valor: number): number | null =>
    vendaMes != null && vendaMes > 0
      ? Math.round((valor / vendaMes) * 10000) / 10000
      : null;

  // CMV MP = consumo de MP. O custo das refeições fica só no quadro informativo.
  const cmvMpValor = cmvMpDeConsumo(consumoMp, calcRef.custoTotal);
  const cmvEmbalagensValor = Math.round(consumoEmb * 100) / 100;
  const cmvBebidasValor = Math.round(consumoBeb * 100) / 100;
  const cmvTotalValor =
    Math.round((cmvMpValor + cmvEmbalagensValor + cmvBebidasValor) * 100) / 100;

  const comprasMp = linhas
    .filter((l) => l.secao === 'MATERIA_PRIMA')
    .reduce((a, l) => a + l.comprasValor, 0);
  const comprasEmb = linhas
    .filter((l) => l.secao === 'EMBALAGEM')
    .reduce((a, l) => a + l.comprasValor, 0);
  const comprasBeb = linhas
    .filter((l) => l.secao === 'BEBIDA')
    .reduce((a, l) => a + l.comprasValor, 0);
  const comprasTotal = comprasMp + comprasEmb + comprasBeb;

  const valoresManuais = parseValoresManuais(fechamento.valoresManuais);
  const cmvComManual = aplicarValoresManuaisNosTotais(
    {
      cmvMp: { valor: cmvMpValor, pct: pctOf(cmvMpValor) },
      cmvEmbalagens: { valor: cmvEmbalagensValor, pct: pctOf(cmvEmbalagensValor) },
      cmvBebidas: { valor: cmvBebidasValor, pct: pctOf(cmvBebidasValor) },
      cmvTotal: { valor: cmvTotalValor, pct: pctOf(cmvTotalValor) },
      vendaMes,
    },
    valoresManuais,
  );

  // Saldo com qtd>0 e custo PENDENTE — aviso de itens não valorizados
  let semCustoCount = 0;
  let semCustoValorNaoValorizado = 0;
  for (const l of linhas) {
    if (!(l.estoqueFinal > 0)) continue;
    if (l.custoOrigemFinal !== 'PENDENTE' && l.custoMedioFinal != null) continue;
    if (l.custoOrigemFinal === 'PENDENTE' || l.custoMedioFinal == null) {
      semCustoCount += 1;
      const m = String(l.custoOrigemDetalheFinal || '').match(
        /custo anterior\s*R\$\s*([\d.,]+)/i,
      );
      let ant: number | null = null;
      if (m?.[1]) {
        const raw = m[1].includes(',')
          ? m[1].replace(/\./g, '').replace(',', '.')
          : m[1];
        const nAnt = Number(raw);
        if (Number.isFinite(nAnt) && nAnt > 0) ant = nAnt;
      }
      if (ant != null) semCustoValorNaoValorizado += l.estoqueFinal * ant;
    }
  }
  semCustoValorNaoValorizado =
    Math.round(semCustoValorNaoValorizado * 100) / 100;

  return {
    fechamento,
    linhas,
    alertasTransferencia,
    pendencias,
    secoesSemSaldoFinal,
    transferencias: docsTransf,
    orfaosCatalogoCount: orfaosCatalogo.length,
    valoresManuais,
    refeicoes: refeicaoRows.map((r) => ({
      id: r.id,
      data: r.data.toISOString().slice(0, 10),
      categoria: r.categoria,
      consumidor: r.consumidor,
      formaPagamento: r.formaPagamento,
      valorItens: n(r.valorItens),
      origem: r.origem,
      ignorada: r.ignorada,
    })),
    totais: {
      consumoValor,
      consumoMp,
      comprasValor: linhas.reduce((a, l) => a + l.comprasValor, 0),
      transfEnviadaValor: linhas.reduce((a, l) => a + l.transfEnviadaValor, 0),
      transfRecebidaValor: linhas.reduce((a, l) => a + l.transfRecebidaValor, 0),
      ajustesValor,
      vendaMes,
      pctCmvMpBruto:
        vendaMes != null && vendaMes > 0 ? calcRef.pctCmvMpBruto : null,
      custoRefeicoes: calcRef.custoTotal,
      cmvMp: cmvComManual.cmvMp,
      cmvEmbalagens: cmvComManual.cmvEmbalagens,
      cmvBebidas: cmvComManual.cmvBebidas,
      cmvTotal: cmvComManual.cmvTotal,
      temManualCmv: cmvComManual.temManualCmv,
      semEstoqueFinal: !fimMap.size,
      semCustoPendentes: {
        count: semCustoCount,
        valorNaoValorizado: semCustoValorNaoValorizado,
      },
      ritmo: {
        materiaPrima: { valor: comprasMp, pct: pctOf(comprasMp) },
        embalagens: { valor: comprasEmb, pct: pctOf(comprasEmb) },
        bebidas: { valor: comprasBeb, pct: pctOf(comprasBeb) },
        total: { valor: comprasTotal, pct: pctOf(comprasTotal) },
      },
      refeicoesPorCategoria: calcRef.porCategoria,
    },
  };
}

export function parseAjustes(raw: unknown): AjusteFechamento[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((a, i) => {
    const o = a as Record<string, unknown>;
    return {
      id: String(o.id ?? `adj-${i}`),
      secao: (o.secao as AjusteFechamento['secao']) || 'GERAL',
      descricao: String(o.descricao ?? ''),
      valor: Number(o.valor ?? 0),
      criadoPorId: o.criadoPorId != null ? String(o.criadoPorId) : null,
      criadoEm: String(o.criadoEm ?? new Date().toISOString()),
    };
  });
}

export function parseRefeicoes(raw: unknown): RefeicaoFuncionario[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((a, i) => {
    const o = a as Record<string, unknown>;
    return {
      id: String(o.id ?? `ref-${i}`),
      descricao: String(o.descricao ?? ''),
      valorVenda: Number(o.valorVenda ?? 0),
    };
  });
}

/** Lojas que permitem informar CMV/estoque manualmente no fechamento. */
export const CMV_MANUAL_STORE_SLUGS = ['pilarzinho', 'portao', 'uberaba'] as const;
export type CmvManualStoreSlug = (typeof CMV_MANUAL_STORE_SLUGS)[number];

export function lojaPermiteValoresManuais(storeSlug: string): boolean {
  return (CMV_MANUAL_STORE_SLUGS as readonly string[]).includes(storeSlug);
}

export type ValoresManuaisFechamento = {
  cmvMp: number | null;
  cmvEmbalagens: number | null;
  cmvBebidas: number | null;
  estoqueInicial: number | null;
  estoqueFinal: number | null;
};

export function parseValoresManuais(raw: unknown): ValoresManuaisFechamento {
  const empty: ValoresManuaisFechamento = {
    cmvMp: null,
    cmvEmbalagens: null,
    cmvBebidas: null,
    estoqueInicial: null,
    estoqueFinal: null,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return empty;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown): number | null => {
    if (v == null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    cmvMp: num(o.cmvMp),
    cmvEmbalagens: num(o.cmvEmbalagens),
    cmvBebidas: num(o.cmvBebidas),
    estoqueInicial: num(o.estoqueInicial),
    estoqueFinal: num(o.estoqueFinal),
  };
}

export function aplicarValoresManuaisNosTotais(
  totais: {
    cmvMp: ResumoCmvSecao;
    cmvEmbalagens: ResumoCmvSecao;
    cmvBebidas: ResumoCmvSecao;
    cmvTotal: ResumoCmvSecao;
    vendaMes: number | null;
  },
  manual: ValoresManuaisFechamento,
): {
  cmvMp: ResumoCmvSecao;
  cmvEmbalagens: ResumoCmvSecao;
  cmvBebidas: ResumoCmvSecao;
  cmvTotal: ResumoCmvSecao;
  temManualCmv: boolean;
} {
  const pctOf = (valor: number): number | null =>
    totais.vendaMes != null && totais.vendaMes > 0
      ? Math.round((valor / totais.vendaMes) * 10000) / 10000
      : null;

  const cmvMpValor = manual.cmvMp ?? totais.cmvMp.valor;
  const cmvEmbValor = manual.cmvEmbalagens ?? totais.cmvEmbalagens.valor;
  const cmvBebValor = manual.cmvBebidas ?? totais.cmvBebidas.valor;
  const cmvTotalValor = Math.round((cmvMpValor + cmvEmbValor + cmvBebValor) * 100) / 100;
  const temManualCmv =
    manual.cmvMp != null ||
    manual.cmvEmbalagens != null ||
    manual.cmvBebidas != null;

  return {
    cmvMp: { valor: cmvMpValor, pct: pctOf(cmvMpValor) },
    cmvEmbalagens: { valor: cmvEmbValor, pct: pctOf(cmvEmbValor) },
    cmvBebidas: { valor: cmvBebValor, pct: pctOf(cmvBebValor) },
    cmvTotal: { valor: cmvTotalValor, pct: pctOf(cmvTotalValor) },
    temManualCmv,
  };
}
