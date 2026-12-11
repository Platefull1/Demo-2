'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Download,
  Lock,
  Pencil,
  RefreshCw,
  Unlock,
} from 'lucide-react';
import {
  DismissibleNoticeBox,
  DismissibleNoticeChip,
  useDismissibleNotice,
} from '@/components/cmv-real/DismissibleNotice';
import { AnimatedNumber } from '@/components/ui/animated-number';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { fingerprintMessages } from '@/lib/cmv-real/dismiss-storage';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { MonthPicker } from '@/components/ui/month-picker';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { CMV_STORE_LABELS, formatQuantidadeBr } from '@/lib/nfe/ui-labels';
import { cn } from '@/lib/utils';

type Linha = {
  estoqueInsumoId: string;
  nome: string;
  secao: string;
  unidade: string;
  estoqueInicial: number;
  custoMedioInicial: number | null;
  custoOrigemInicial: string | null;
  custoOrigemDetalheInicial: string | null;
  comprasQtd: number;
  comprasValor: number;
  transfEnviadaQtd: number;
  transfEnviadaValor: number;
  transfRecebidaQtd: number;
  transfRecebidaValor: number;
  desperdicioQtd: number;
  estoqueFinal: number;
  custoMedioFinal: number | null;
  custoOrigemFinal: string | null;
  custoOrigemDetalheFinal: string | null;
  consumoQtd: number;
  consumoValor: number;
  comprasPorSemana: Record<string, { qtd: number; valor: number }>;
};

type ResumoSecao = { valor: number; pct: number | null };

type ValoresManuais = {
  cmvMp: number | null;
  cmvEmbalagens: number | null;
  cmvBebidas: number | null;
  estoqueInicial: number | null;
  estoqueFinal: number | null;
};

type Ajuste = {
  id: string;
  secao: string;
  descricao: string;
  valor: number;
  criadoEm: string;
};

const VALORES_MANUAIS_VAZIO: ValoresManuais = {
  cmvMp: null,
  cmvEmbalagens: null,
  cmvBebidas: null,
  estoqueInicial: null,
  estoqueFinal: null,
};

const SECAO_LABEL: Record<string, string> = {
  MATERIA_PRIMA: 'Matéria-prima',
  EMBALAGEM: 'Embalagem',
  BEBIDA: 'Bebida',
  GERAL: 'Geral',
};

const REFEICAO_CAT_LABEL: Record<string, string> = {
  BOYS: 'Boys',
  LOJA: 'Loja',
  CENTRAL: 'Central',
  SEGURANCA: 'Segurança',
  SOCIO: 'Sócio',
  OUTROS: 'Outros',
};

const COL_TOOLTIPS: Record<string, string> = {
  Ini: 'Estoque inicial',
  Compras: 'Compras no mês',
  S1: 'Semana 1 (dias 1–7)',
  S2: 'Semana 2 (dias 8–14)',
  S3: 'Semana 3 (dias 15–21)',
  S4: 'Semana 4 (dias 22–28)',
  S5: 'Semana 5 (dias 29–fim)',
  'Transf. env.': 'Transferências enviadas',
  'Transf. rec.': 'Transferências recebidas',
  'Desp.': 'Desperdício',
  Final: 'Estoque final',
  Consumo: 'Consumo (quantidade)',
  'R$': 'Consumo (valor)',
};

function fmt(n: number, d = 2) {
  return n.toLocaleString('pt-BR', {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

function fmtMoney(n: number) {
  return n.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}

/** Competência civil atual em America/Sao_Paulo (YYYY-MM). */
function competenciaAgoraSp(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  return `${y}-${m}`;
}

/** Exibe calculadoEm ISO como dd/MM/yyyy HH:mm (horário de Brasília). */
function fmtSyncSp(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Última sync automática: dd/MM HH:mm (Brasília). */
function fmtSyncAutoSp(iso: string | undefined | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function cellNum(
  n: number,
  opts?: { decimals?: number; tone?: 'destructive' | 'success' | 'foreground' }
) {
  const zero = n === 0 || Object.is(n, -0);
  if (zero) {
    return (
      <span className="tabular-nums text-muted-foreground">–</span>
    );
  }
  const tone = opts?.tone ?? 'foreground';
  const text =
    opts?.decimals != null ? fmt(n, opts.decimals) : formatQuantidadeBr(n);
  return (
    <span
      className={cn(
        'tabular-nums',
        tone === 'destructive' && 'text-destructive',
        tone === 'success' && 'text-success',
        tone === 'foreground' && 'text-foreground'
      )}
    >
      {text}
    </span>
  );
}

function HeadTip({ label }: { label: string }) {
  const tip = COL_TOOLTIPS[label];
  if (!tip) return <>{label}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="cursor-help border-b border-dotted border-muted-foreground/50">
          {label}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

export default function CmvRealFechamentoPage() {
  const now = new Date();
  const [storeSlug, setStoreSlug] = useState('ahu');
  const [storeReady, setStoreReady] = useState(false);
  const [competencia, setCompetencia] = useState(
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  );
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [ajustes, setAjustes] = useState<Ajuste[]>([]);
  const [pendencias, setPendencias] = useState<
    Array<{ tipo?: string; mensagem: string; href?: string | null }>
  >([]);
  const [status, setStatus] = useState('ABERTO');
  const [vendaMes, setVendaMes] = useState('');
  const [vendaMesOrigem, setVendaMesOrigem] = useState<string | null>(null);
  const [vendaMesSaipos, setVendaMesSaipos] = useState<number | null>(null);
  const [vendaMesDetalhe, setVendaMesDetalhe] = useState<{
    vendaBruta: number;
    taxaEntregaExcluida: number;
    consumoInterno: number;
    creditosExcluidos: number;
    vendaLiquida: number;
    calculadoEm?: string;
    limiteTaxa: number;
    taxasAcimaLimiteDistintas: number[];
    jantasComValor: Array<{
      idSale: string;
      saleNumber: string | null;
      data: string;
      formaPagamento: string;
      valor: number;
    }>;
    formasDesconhecidas: string[];
    ajusteVenda: {
      valor: number;
      motivo: string;
      criadoPorId: string;
      criadoEm: string;
    } | null;
  } | null>(null);
  const [ajusteVendaValor, setAjusteVendaValor] = useState('');
  const [ajusteVendaMotivo, setAjusteVendaMotivo] = useState('');
  const [ultimaSyncAuto, setUltimaSyncAuto] = useState<{
    createdAt: string;
    status: 'SUCESSO' | 'FALHA';
    erro: string | null;
  } | null>(null);
  const [syncingRefeicoes, setSyncingRefeicoes] = useState(false);
  const [refeicoes, setRefeicoes] = useState<
    Array<{
      id: string;
      data: string;
      categoria: string;
      consumidor: string | null;
      valorItens: number;
      ignorada: boolean;
      origem: string;
    }>
  >([]);
  const [expandedCat, setExpandedCat] = useState<string | null>(null);
  const [totais, setTotais] = useState<{
    consumoValor: number;
    consumoMp?: number;
    ajustesValor: number;
    vendaMes: number | null;
    pctCmvMpBruto?: number | null;
    custoRefeicoes?: number;
    cmvMp?: ResumoSecao;
    cmvEmbalagens?: ResumoSecao;
    cmvBebidas?: ResumoSecao;
    cmvTotal?: ResumoSecao;
    temManualCmv?: boolean;
    semEstoqueFinal?: boolean;
    semCustoPendentes?: {
      count: number;
      valorNaoValorizado: number;
    };
    ritmo?: {
      materiaPrima: ResumoSecao;
      embalagens: ResumoSecao;
      bebidas: ResumoSecao;
      total: ResumoSecao;
    };
    refeicoesPorCategoria?: Array<{
      categoria: string;
      quantidade: number;
      valorItens: number;
      custo: number;
    }>;
  } | null>(null);
  const [secoesSemSaldoFinal, setSecoesSemSaldoFinal] = useState<string[]>([]);
  const [canFechar, setCanFechar] = useState(false);
  const [canReabrir, setCanReabrir] = useState(false);
  const [lojaTravada, setLojaTravada] = useState(false);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [adjSecao, setAdjSecao] = useState('MATERIA_PRIMA');
  const [adjDesc, setAdjDesc] = useState('');
  const [adjValor, setAdjValor] = useState('');
  const [contagens, setContagens] = useState<
    Array<{
      id: string;
      lojaNome: string | null;
      storeSlug: string | null;
      lojaNaoIdentificada: boolean;
      itensCount: number;
      updatedAt: string;
    }>
  >([]);
  const [contagemEscolhida, setContagemEscolhida] = useState('');
  const [storeOverrideContagem, setStoreOverrideContagem] = useState('');
  const [canEditarManuais, setCanEditarManuais] = useState(false);
  const [valoresManuais, setValoresManuais] =
    useState<ValoresManuais>(VALORES_MANUAIS_VAZIO);
  /** CMV KPI em edição inline: cmvMp | cmvEmbalagens | cmvBebidas */
  const [editCmvCampo, setEditCmvCampo] = useState<
    'cmvMp' | 'cmvEmbalagens' | 'cmvBebidas' | null
  >(null);
  const [editCmvDraft, setEditCmvDraft] = useState('');
  /** Produto em edição de estoque: `${alvo}:${estoqueInsumoId}` */
  const [editSaldoKey, setEditSaldoKey] = useState<string | null>(null);
  const [editSaldoQtd, setEditSaldoQtd] = useState('');
  const [editSaldoCusto, setEditSaldoCusto] = useState('');

  const lojasOpts = allowed.length > 0 ? allowed : Object.keys(CMV_STORE_LABELS);

  const load = useCallback(async () => {
    setLoading(true);
    setMsg(null);
    try {
      const [res, resC] = await Promise.all([
        fetch(
          `/api/cmv-real/fechamento?storeSlug=${storeSlug}&competencia=${competencia}`,
          { cache: 'no-store' }
        ),
        fetch('/api/cmv-real/contagens', { cache: 'no-store' }),
      ]);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro');
      setLinhas(data.linhas || []);
      setAjustes(data.fechamento?.ajustes || []);
      setPendencias(
        (data.pendencias || []).map((p: unknown) =>
          typeof p === 'string'
            ? { mensagem: p }
            : (p as { mensagem: string; href?: string | null; tipo?: string }),
        ),
      );
      setStatus(data.fechamento?.status || 'ABERTO');
      setVendaMes(
        data.fechamento?.vendaMes != null ? String(data.fechamento.vendaMes) : ''
      );
      setVendaMesOrigem(data.fechamento?.vendaMesOrigem ?? null);
      setVendaMesDetalhe(data.fechamento?.vendaMesDetalhe ?? null);
      setUltimaSyncAuto(data.ultimaSyncAuto ?? null);
      if (data.fechamento?.vendaMesDetalhe?.vendaLiquida != null) {
        const d = data.fechamento.vendaMesDetalhe;
        const adj = d.ajusteVenda?.valor ?? 0;
        setVendaMesSaipos(Math.round((d.vendaLiquida + adj) * 100) / 100);
      }
      setRefeicoes(data.refeicoesSaipos || []);
      setTotais(data.totais);
      setSecoesSemSaldoFinal(Array.isArray(data.secoesSemSaldoFinal) ? data.secoesSemSaldoFinal : []);
      setCanFechar(data.canFechar === true);
      setCanReabrir(data.canReabrir === true);
      setLojaTravada(data.lojaTravada === true);
      setAllowed(data.allowedStoreSlugs || []);
      setCanEditarManuais(data.canEditarManuais === true);
      setValoresManuais(
        data.fechamento?.valoresManuais
          ? { ...VALORES_MANUAIS_VAZIO, ...data.fechamento.valoresManuais }
          : VALORES_MANUAIS_VAZIO,
      );
      if (resC.ok) {
        const dc = await resC.json();
        setContagens(dc.contagens || []);
      }
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    } finally {
      setLoading(false);
    }
  }, [storeSlug, competencia]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/cmv-real/access', { cache: 'no-store' });
        const d = await res.json();
        if (
          !cancelled &&
          !d.isAdmin &&
          Array.isArray(d.allowedStoreSlugs) &&
          d.allowedStoreSlugs.length >= 1
        ) {
          setStoreSlug(d.allowedStoreSlugs[0]);
        }
      } finally {
        if (!cancelled) setStoreReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!storeReady) return;
    void load();
  }, [load, storeReady]);

  const patch = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/cmv-real/fechamento', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeSlug, competencia, ...body }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Falha');
    return data;
  };

  const salvarVenda = async () => {
    try {
      await patch({
        action: 'set_venda',
        vendaMes:
          vendaMes === '' ? null : Number(String(vendaMes).replace(',', '.')),
      });
      setMsg('Venda/mês salva');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const parseNumBr = (raw: string): number | null => {
    const t = raw.trim();
    if (!t) return null;
    const n = Number(t.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(n) ? n : NaN;
  };

  const abrirEditCmv = (
    campo: 'cmvMp' | 'cmvEmbalagens' | 'cmvBebidas',
    valorAtual: number | null | undefined,
  ) => {
    setEditCmvCampo(campo);
    setEditCmvDraft(
      valorAtual != null ? String(valorAtual).replace('.', ',') : '',
    );
  };

  const salvarEditCmv = async () => {
    const campo = editCmvCampo;
    if (!campo) return;
    const valor = parseNumBr(editCmvDraft);
    if (valor !== null && Number.isNaN(valor)) {
      setMsg('Valor inválido');
      return;
    }
    setEditCmvCampo(null);
    setEditCmvDraft('');
    try {
      await patch({
        action: 'set_valores_manuais',
        campo,
        valor,
      });
      setMsg('CMV salvo');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const abrirEditSaldo = (
    alvo: 'inicial' | 'final',
    l: Linha,
  ) => {
    const qtd = alvo === 'final' ? l.estoqueFinal : l.estoqueInicial;
    const custo =
      alvo === 'final' ? l.custoMedioFinal : l.custoMedioInicial;
    setEditSaldoKey(`${alvo}:${l.estoqueInsumoId}`);
    setEditSaldoQtd(qtd ? String(qtd).replace('.', ',') : '');
    setEditSaldoCusto(
      custo != null ? String(custo).replace('.', ',') : '',
    );
  };

  const salvarEditSaldo = async (estoqueInsumoId: string, alvo: 'inicial' | 'final') => {
    const key = `${alvo}:${estoqueInsumoId}`;
    if (editSaldoKey !== key) return;
    const qtd = parseNumBr(editSaldoQtd);
    const custo = parseNumBr(editSaldoCusto);
    if (qtd !== null && Number.isNaN(qtd)) {
      setMsg('Quantidade inválida');
      return;
    }
    if (custo !== null && Number.isNaN(custo)) {
      setMsg('Custo inválido');
      return;
    }
    setEditSaldoKey(null);
    try {
      await patch({
        action: 'set_saldo_produto',
        alvoCusto: alvo,
        estoqueInsumoId,
        qtdFinal: qtd ?? 0,
        custoMedio: custo,
      });
      setMsg(alvo === 'final' ? 'Estoque final salvo' : 'Estoque inicial salvo');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const syncRefeicoes = async () => {
    setSyncingRefeicoes(true);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/cmv-real/refeicoes/sync?loja=${storeSlug}&competencia=${competencia}`,
        { method: 'POST' }
      );
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha no sync');
      setVendaMesSaipos(
        typeof data.vendaMesSaipos === 'number' ? data.vendaMesSaipos : null
      );
      if (data.vendaMesDetalhe) setVendaMesDetalhe(data.vendaMesDetalhe);
      const formas =
        Array.isArray(data.formasDesconhecidas) && data.formasDesconhecidas.length
          ? ` · Formas novas: ${data.formasDesconhecidas.length}`
          : '';
      setMsg(
        `Refeições: ${data.upserted} upsert(s). Venda líquida Saipos: ${fmtMoney(data.vendaMesSaipos ?? 0)}${formas}`
      );
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro no sync');
    } finally {
      setSyncingRefeicoes(false);
    }
  };

  const usarVendaSaipos = async () => {
    if (vendaMesSaipos == null && !vendaMesDetalhe) return;
    const ok = window.confirm(
      `Substituir a venda do mês pelo valor da Saipos (${fmtMoney(vendaMesSaipos ?? 0)})?`
    );
    if (!ok) return;
    try {
      await patch({
        action: 'usar_venda_saipos',
        ...(vendaMesSaipos != null ? { vendaMesSaipos } : {}),
      });
      setMsg('Venda do mês atualizada com o valor da Saipos');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const salvarAjusteVenda = async () => {
    try {
      await patch({
        action: 'set_ajuste_venda',
        valor: Number(String(ajusteVendaValor).replace(',', '.')),
        motivo: ajusteVendaMotivo,
      });
      setAjusteVendaValor('');
      setAjusteVendaMotivo('');
      setMsg('Ajuste de venda salva');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const limparAjusteVenda = async () => {
    try {
      await patch({ action: 'clear_ajuste_venda' });
      setMsg('Ajuste de venda removido');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const setRefeicaoIgnorada = async (id: string, ignorada: boolean) => {
    try {
      const res = await fetch('/api/cmv-real/refeicoes', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_ignorada',
          storeSlug,
          competencia,
          id,
          ignorada,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const addAjuste = async () => {
    try {
      await patch({
        action: 'add_ajuste',
        secao: adjSecao,
        descricao: adjDesc,
        valor: Number(String(adjValor).replace(',', '.')),
      });
      setAdjDesc('');
      setAdjValor('');
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const aplicarContagem = async () => {
    if (!contagemEscolhida) return;
    const c = contagens.find((x) => x.id === contagemEscolhida);
    const slug = c?.lojaNaoIdentificada
      ? storeOverrideContagem
      : c?.storeSlug || storeSlug;
    if (!slug) {
      setMsg('Escolha a loja da contagem não identificada');
      return;
    }
    try {
      const res = await fetch('/api/cmv-real/contagens', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contagemId: contagemEscolhida,
          storeSlug: slug,
          competencia,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Falha');
      setMsg(`Contagem aplicada: ${data.gravados} itens`);
      await load();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : 'Erro');
    }
  };

  const porSecao = useMemo(() => {
    const m = new Map<string, Linha[]>();
    for (const l of linhas) {
      const arr = m.get(l.secao) || [];
      arr.push(l);
      m.set(l.secao, arr);
    }
    return m;
  }, [linhas]);

  const aberto = status === 'ABERTO';

  const pendenciasFingerprint = useMemo(
    () => fingerprintMessages(pendencias.map((p) => p.mensagem)),
    [pendencias]
  );
  const parcialFingerprint = useMemo(
    () =>
      fingerprintMessages([
        String(Boolean(totais?.semEstoqueFinal)),
        ...secoesSemSaldoFinal,
      ]),
    [totais?.semEstoqueFinal, secoesSemSaldoFinal]
  );

  const pendenciasNotice = useDismissibleNotice({
    kind: 'pendencias',
    storeSlug,
    competencia,
    fingerprint: pendenciasFingerprint,
    enabled: pendencias.length > 0,
  });
  const parcialNotice = useDismissibleNotice({
    kind: 'cmv-parcial',
    storeSlug,
    competencia,
    fingerprint: parcialFingerprint,
    enabled: Boolean(totais?.semEstoqueFinal),
  });

  const kpiVenda =
    totais?.vendaMes != null
      ? totais.vendaMes
      : vendaMes !== ''
        ? Number(String(vendaMes).replace(',', '.'))
        : null;

  // Camada de exibição: manter último KPI válido durante reload (sem zerar)
  const lastTotaisRef = useRef(totais);
  if (totais) lastTotaisRef.current = totais;
  const displayTotais = totais ?? lastTotaisRef.current;
  const kpisStale = loading && lastTotaisRef.current != null;

  return (
    <TooltipProvider>
      <div className="space-y-6">
        {/* Toolbar */}
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={storeSlug}
              disabled={lojaTravada && lojasOpts.length <= 1}
              onValueChange={setStoreSlug}
            >
              <SelectTrigger className="h-8 w-[140px] text-sm">
                <SelectValue placeholder="Loja" />
              </SelectTrigger>
              <SelectContent>
                {lojasOpts.map((s) => (
                  <SelectItem key={s} value={s}>
                    {CMV_STORE_LABELS[s] || s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <MonthPicker
              value={competencia}
              onChange={setCompetencia}
            />
            <Badge
              variant="secondary"
              className={cn(
                'border-transparent font-normal',
                aberto
                  ? 'bg-muted text-muted-foreground'
                  : 'bg-success/15 text-success'
              )}
            >
              {aberto ? 'Aberto' : 'Fechado'}
            </Badge>
            {pendenciasNotice.dismissed && (
              <DismissibleNoticeChip
                label={`Pendências (${pendencias.length})`}
                onClick={pendenciasNotice.reopen}
              />
            )}
            {parcialNotice.dismissed && (
              <DismissibleNoticeChip
                label="Aviso de CMV parcial"
                onClick={parcialNotice.reopen}
              />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" asChild>
              <a
                href={`/api/cmv-real/fechamento?storeSlug=${storeSlug}&competencia=${competencia}&export=xlsx`}
              >
                <Download className="size-4" />
                Exportar XLSX
              </a>
            </Button>
            {canFechar && aberto && (
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  void patch({ action: 'fechar' })
                    .then(load)
                    .catch((e) => setMsg(e.message))
                }
              >
                <Lock className="size-4" />
                Fechar mês
              </Button>
            )}
            {canReabrir && !aberto && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  void patch({ action: 'reabrir' })
                    .then(load)
                    .catch((e) => setMsg(e.message))
                }
              >
                <Unlock className="size-4" />
                Reabrir
              </Button>
            )}
          </div>
        </div>

        {totais?.semCustoPendentes &&
        totais.semCustoPendentes.count > 0 ? (
          <div
            className="rounded-md border border-border bg-card px-4 py-3 text-sm text-foreground"
            role="status"
          >
            <p className="font-medium">
              {totais.semCustoPendentes.count}{' '}
              {totais.semCustoPendentes.count === 1
                ? 'item com saldo sem custo'
                : 'itens com saldo sem custo'}{' '}
              ({fmtMoney(totais.semCustoPendentes.valorNaoValorizado)} não
              valorizado)
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Sem compra na loja neste mês (ou fator de unidade pendente). O
              custo fica em revisão — não é erro de cálculo.
            </p>
          </div>
        ) : null}

        {pendenciasNotice.open && (
          <DismissibleNoticeBox
            title="Pendências (não bloqueiam)"
            onDismiss={pendenciasNotice.dismiss}
          >
            {pendencias.map((p, i) => (
              <p key={`${p.tipo || 'p'}-${i}`}>
                •{' '}
                {p.href ? (
                  <Link
                    href={p.href}
                    className="underline underline-offset-2 text-foreground hover:text-primary"
                  >
                    {p.mensagem}
                  </Link>
                ) : (
                  p.mensagem
                )}
              </p>
            ))}
          </DismissibleNoticeBox>
        )}

        {msg ? (
          <p className="text-sm text-destructive" role="alert">
            {msg}
          </p>
        ) : null}

        {parcialNotice.open && (
          <DismissibleNoticeBox
            title="CMV parcial — sem estoque final, não comparável"
            onDismiss={parcialNotice.dismiss}
          >
            <p>
              O valor dos cards inclui o estoque inicial como se tivesse sido
              consumido. Use o ritmo (compras ÷ venda) ao lado de cada seção
              para comparar com a planilha.
            </p>
          </DismissibleNoticeBox>
        )}

        {/* Resumo CMV por seção (espelha a planilha) */}
        {loading && !displayTotais ? (
          <Card className="overflow-hidden">
            <CardContent className="p-0">
              <div className="grid grid-cols-2 xl:grid-cols-4">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div
                    key={i}
                    className={cn(
                      'px-4 py-4',
                      (i === 0 || i === 2) && 'border-r border-border',
                      (i === 0 || i === 1) &&
                        'border-b border-border xl:border-b-0',
                      i < 3 && 'xl:border-r'
                    )}
                  >
                    <Skeleton className="h-4 w-28 mb-3" />
                    <Skeleton className="h-9 w-36" />
                    <Skeleton className="h-3 w-20 mt-2" />
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        ) : displayTotais ? (
          <Card
            className={cn(
              'overflow-hidden transition-opacity duration-200',
              kpisStale && 'opacity-60'
            )}
          >
            <CardContent className="p-0">
              <div className="grid grid-cols-2 xl:grid-cols-4">
                {(
                  [
                    {
                      label: 'CMV Matéria-prima',
                      r: displayTotais.cmvMp,
                      secao: 'MATERIA_PRIMA',
                      ritmo: displayTotais.ritmo?.materiaPrima,
                      manualCampo: 'cmvMp' as const,
                      manualValor: valoresManuais.cmvMp,
                    },
                    {
                      label: 'CMV Embalagens',
                      r: displayTotais.cmvEmbalagens,
                      secao: 'EMBALAGEM',
                      ritmo: displayTotais.ritmo?.embalagens,
                      manualCampo: 'cmvEmbalagens' as const,
                      manualValor: valoresManuais.cmvEmbalagens,
                    },
                    {
                      label: 'CMV Bebidas',
                      r: displayTotais.cmvBebidas,
                      secao: 'BEBIDA',
                      ritmo: displayTotais.ritmo?.bebidas,
                      manualCampo: 'cmvBebidas' as const,
                      manualValor: valoresManuais.cmvBebidas,
                    },
                    {
                      label: 'CMV Total',
                      r: displayTotais.cmvTotal,
                      secao: '',
                      ritmo: displayTotais.ritmo?.total,
                      manualCampo: null,
                      manualValor: null,
                    },
                  ] as const
                ).map((k, i) => {
                  const semSaldoFim = k.secao !== '' && secoesSemSaldoFinal.includes(k.secao);
                  const podeEditar =
                    canEditarManuais &&
                    canFechar &&
                    aberto &&
                    k.manualCampo != null;
                  const editando =
                    podeEditar && editCmvCampo === k.manualCampo;
                  return (
                  <div
                    key={k.label}
                    className={cn(
                      'px-4 py-4',
                      (i === 0 || i === 2) && 'border-r border-border',
                      (i === 0 || i === 1) &&
                        'border-b border-border xl:border-b-0',
                      i < 3 && 'xl:border-r'
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="text-sm text-muted-foreground">{k.label}</p>
                      {podeEditar && !editando ? (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-7 shrink-0 -mt-1 -mr-1"
                          title={`Editar ${k.label}`}
                          onClick={() =>
                            abrirEditCmv(
                              k.manualCampo!,
                              k.manualValor ?? k.r?.valor ?? null,
                            )
                          }
                        >
                          <Pencil className="size-3.5 text-muted-foreground" />
                        </Button>
                      ) : null}
                    </div>
                    {editando ? (
                      <Input
                        autoFocus
                        value={editCmvDraft}
                        onChange={(e) => setEditCmvDraft(e.target.value)}
                        onBlur={() => void salvarEditCmv()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void salvarEditCmv();
                          }
                          if (e.key === 'Escape') {
                            setEditCmvCampo(null);
                            setEditCmvDraft('');
                          }
                        }}
                        placeholder="0,00"
                        inputMode="decimal"
                        className="mt-1 h-10 text-2xl font-semibold tabular-nums"
                      />
                    ) : (
                      <p className="text-3xl font-semibold tabular-nums text-foreground mt-1">
                        {k.r != null ? (
                          <AnimatedNumber value={k.r.valor} format="currency" />
                        ) : (
                          '–'
                        )}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                      {k.r?.pct != null ? (
                        <>
                          <AnimatedNumber value={k.r.pct} format="percent" />
                          {' da venda'}
                          {k.manualValor != null ? ' · manual' : null}
                        </>
                      ) : kpiVenda != null ? (
                        k.manualValor != null ? 'Valor manual' : '–'
                      ) : (
                        'Informe a venda'
                      )}
                    </p>
                    {k.manualValor == null && semSaldoFim && (
                      <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1">
                        <AlertTriangle className="size-3 shrink-0" aria-hidden />
                        parcial: sem contagem final
                      </p>
                    )}
                    {k.manualValor == null &&
                    displayTotais.semEstoqueFinal &&
                    k.ritmo ? (
                      <p className="text-xs text-muted-foreground mt-1 tabular-nums">
                        Ritmo{' '}
                        <AnimatedNumber
                          value={k.ritmo.valor}
                          format="currency"
                        />
                        {k.ritmo.pct != null ? (
                          <>
                            {' · '}
                            <AnimatedNumber
                              value={k.ritmo.pct}
                              format="percent"
                            />
                            {' da venda'}
                          </>
                        ) : null}
                      </p>
                    ) : null}
                  </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        ) : null}

        {/* Forms */}
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-md border border-border bg-card p-4 space-y-3">
            <div>
              <p className="text-base font-semibold text-foreground">
                Venda do mês
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Líquida Saipos = bruto − taxas {'>'} limite − consumo − créditos.
                {vendaMesOrigem ? ` Origem atual: ${vendaMesOrigem}.` : ''}
                {competencia === competenciaAgoraSp() &&
                fmtSyncSp(vendaMesDetalhe?.calculadoEm)
                  ? ` Parcial até ${fmtSyncSp(vendaMesDetalhe?.calculadoEm)}.`
                  : ''}
              </p>
              {ultimaSyncAuto && fmtSyncAutoSp(ultimaSyncAuto.createdAt) ? (
                <p
                  className={cn(
                    'mt-1 flex items-center gap-1.5 text-xs',
                    ultimaSyncAuto.status === 'FALHA'
                      ? 'text-destructive'
                      : 'text-muted-foreground',
                  )}
                  title={ultimaSyncAuto.erro ?? undefined}
                >
                  {ultimaSyncAuto.status === 'FALHA' ? (
                    <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
                  ) : null}
                  Última sincronização automática:{' '}
                  {fmtSyncAutoSp(ultimaSyncAuto.createdAt)}
                </p>
              ) : null}
            </div>

            {vendaMesDetalhe ? (
              <div className="rounded-md border border-border overflow-hidden">
                <Table>
                  <TableBody>
                    <TableRow>
                      <TableCell className="py-1.5 text-sm text-muted-foreground">
                        Venda bruta
                      </TableCell>
                      <TableCell className="py-1.5 text-sm tabular-nums text-foreground text-right">
                        {fmtMoney(vendaMesDetalhe.vendaBruta)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="py-1.5 text-sm text-muted-foreground">
                        (−) Taxas entrega {'>'} {fmtMoney(vendaMesDetalhe.limiteTaxa)}
                      </TableCell>
                      <TableCell className="py-1.5 text-sm tabular-nums text-foreground text-right">
                        {fmtMoney(vendaMesDetalhe.taxaEntregaExcluida)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="py-1.5 text-sm text-muted-foreground">
                        (−) Consumo interno
                      </TableCell>
                      <TableCell className="py-1.5 text-sm tabular-nums text-foreground text-right">
                        {fmtMoney(vendaMesDetalhe.consumoInterno)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="py-1.5 text-sm text-muted-foreground">
                        (−) Créditos
                      </TableCell>
                      <TableCell className="py-1.5 text-sm tabular-nums text-foreground text-right">
                        {fmtMoney(vendaMesDetalhe.creditosExcluidos)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="py-1.5 text-sm font-semibold text-foreground">
                        Venda líquida
                      </TableCell>
                      <TableCell className="py-1.5 text-sm font-semibold tabular-nums text-foreground text-right">
                        {fmtMoney(vendaMesDetalhe.vendaLiquida)}
                      </TableCell>
                    </TableRow>
                    {vendaMesDetalhe.ajusteVenda ? (
                      <TableRow>
                        <TableCell className="py-1.5 text-sm text-muted-foreground">
                          (±) Ajuste — {vendaMesDetalhe.ajusteVenda.motivo}
                        </TableCell>
                        <TableCell className="py-1.5 text-sm tabular-nums text-foreground text-right">
                          {fmtMoney(vendaMesDetalhe.ajusteVenda.valor)}
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Sincronize a Saipos para ver a abertura da venda líquida.
              </p>
            )}

            {vendaMesDetalhe &&
            ((vendaMesDetalhe.taxasAcimaLimiteDistintas?.length ?? 0) > 0 ||
              vendaMesDetalhe.jantasComValor.length > 0) ? (
              <div className="space-y-1">
                {(vendaMesDetalhe.taxasAcimaLimiteDistintas?.length ?? 0) > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Taxas {'>'} limite:{' '}
                    <span className="tabular-nums text-foreground">
                      {vendaMesDetalhe.taxasAcimaLimiteDistintas
                        .map((t) => fmtMoney(t))
                        .join(', ')}
                    </span>
                  </p>
                ) : null}
                {vendaMesDetalhe.jantasComValor.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Jantas &gt; 0: {vendaMesDetalhe.jantasComValor.length} pedido(s) ·{' '}
                    <span className="tabular-nums text-foreground">
                      {fmtMoney(
                        vendaMesDetalhe.jantasComValor.reduce((s, j) => s + j.valor, 0),
                      )}
                    </span>
                  </p>
                ) : null}
              </div>
            ) : null}

            {canFechar && aberto && vendaMesDetalhe ? (
              <div className="space-y-2 pt-1 border-t border-border">
                <p className="text-xs text-muted-foreground">Ajuste manual sobre a líquida</p>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={ajusteVendaValor}
                    onChange={(e) => setAjusteVendaValor(e.target.value)}
                    placeholder="Valor (±)"
                    className="h-8 w-28"
                  />
                  <Input
                    value={ajusteVendaMotivo}
                    onChange={(e) => setAjusteVendaMotivo(e.target.value)}
                    placeholder="Motivo (obrigatório)"
                    className="h-8 flex-1 min-w-[10rem]"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-8"
                    onClick={() => void salvarAjusteVenda()}
                  >
                    Aplicar ajuste
                  </Button>
                  {vendaMesDetalhe.ajusteVenda ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8"
                      onClick={() => void limparAjusteVenda()}
                    >
                      Limpar
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground">Valor manual (R$)</label>
              <div className="flex gap-2">
                <Input
                  value={vendaMes}
                  disabled={!aberto || !canFechar}
                  onChange={(e) => setVendaMes(e.target.value)}
                  placeholder="0,00"
                  className="h-9 flex-1"
                />
                {canFechar && aberto && (
                  <Button
                    type="button"
                    size="sm"
                    className="h-9 shrink-0"
                    onClick={() => void salvarVenda()}
                  >
                    Salvar
                  </Button>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <p className="text-sm text-muted-foreground">
                Saipos:{' '}
                <span className="tabular-nums text-foreground font-medium">
                  {vendaMesSaipos != null ? fmtMoney(vendaMesSaipos) : '— (sincronize)'}
                </span>
              </p>
              {canFechar && aberto && (vendaMesSaipos != null || vendaMesDetalhe) && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  onClick={() => void usarVendaSaipos()}
                >
                  Usar valor da Saipos
                </Button>
              )}
            </div>
          </div>

          <div className="rounded-md border border-border bg-card p-4 space-y-3">
            <div>
              <p className="text-base font-semibold text-foreground">
                Ajustes manuais
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Começam vazios a cada mês — nunca são copiados do anterior.
              </p>
            </div>
            {ajustes.length === 0 ? (
              <p className="text-xs text-muted-foreground">Nenhum ajuste</p>
            ) : (
              <div className="rounded-md border border-border overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow className="hover:bg-transparent">
                      <TableHead className="h-8">Seção</TableHead>
                      <TableHead className="h-8">Descrição</TableHead>
                      <TableHead className="h-8 text-right">Valor</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ajustes.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell className="py-1.5 text-xs text-muted-foreground">
                          {SECAO_LABEL[a.secao] || a.secao}
                        </TableCell>
                        <TableCell className="py-1.5 text-xs text-foreground">
                          {a.descricao}
                        </TableCell>
                        <TableCell className="py-1.5 text-xs text-right tabular-nums text-foreground">
                          {fmtMoney(a.valor)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
            {canFechar && aberto && (
              <div className="space-y-2 pt-1">
                <Select value={adjSecao} onValueChange={setAdjSecao}>
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="MATERIA_PRIMA">Matéria-prima</SelectItem>
                    <SelectItem value="EMBALAGEM">Embalagem</SelectItem>
                    <SelectItem value="BEBIDA">Bebida</SelectItem>
                    <SelectItem value="GERAL">Geral</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  placeholder="Descrição"
                  value={adjDesc}
                  onChange={(e) => setAdjDesc(e.target.value)}
                  className="h-9"
                />
                <div className="flex gap-2">
                  <Input
                    placeholder="Valor"
                    value={adjValor}
                    onChange={(e) => setAdjValor(e.target.value)}
                    className="h-9 flex-1"
                  />
                  <Button
                    type="button"
                    size="sm"
                    className="h-9 shrink-0"
                    onClick={() => void addAjuste()}
                  >
                    Adicionar ajuste
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Refeições internas (Saipos) */}
        <div className="rounded-md border border-border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-base font-semibold text-foreground">
                Refeições internas
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Jantas / sócio da API de Dados Saipos. Custo = valor dos itens × %CMV MP bruto.
                {totais?.custoRefeicoes != null
                  ? ` Custo total: ${fmtMoney(totais.custoRefeicoes)}.`
                  : ''}
              </p>
            </div>
            {canFechar && aberto && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0"
                disabled={syncingRefeicoes}
                onClick={() => void syncRefeicoes()}
              >
                <RefreshCw
                  className={cn('size-4', syncingRefeicoes && 'animate-spin')}
                />
                {syncingRefeicoes ? 'Sincronizando…' : 'Sincronizar Saipos'}
              </Button>
            )}
          </div>

          {(totais?.refeicoesPorCategoria?.length ?? 0) === 0 &&
          refeicoes.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">
              Nenhuma refeição nesta competência
              <span className="block text-xs mt-1">
                Sincronize a Saipos para importar jantas e sócio.
              </span>
            </p>
          ) : (
            <div className="rounded-md border border-border overflow-hidden">
              <Table>
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="h-8 w-8" />
                    <TableHead className="h-8">Categoria</TableHead>
                    <TableHead className="h-8 text-right">Qtd</TableHead>
                    <TableHead className="h-8 text-right">Valor itens</TableHead>
                    <TableHead className="h-8 text-right">Custo</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(totais?.refeicoesPorCategoria || []).map((cat) => {
                    const open = expandedCat === cat.categoria;
                    const detalhes = refeicoes.filter(
                      (r) => r.categoria === cat.categoria
                    );
                    return (
                      <Fragment key={cat.categoria}>
                        <TableRow
                          className="cursor-pointer hover:bg-muted/50"
                          onClick={() =>
                            setExpandedCat(open ? null : cat.categoria)
                          }
                        >
                          <TableCell className="py-1.5 w-8">
                            {open ? (
                              <ChevronDown className="size-3.5 text-muted-foreground" />
                            ) : (
                              <ChevronRight className="size-3.5 text-muted-foreground" />
                            )}
                          </TableCell>
                          <TableCell className="py-1.5 text-sm text-foreground">
                            {REFEICAO_CAT_LABEL[cat.categoria] || cat.categoria}
                          </TableCell>
                          <TableCell className="py-1.5 text-sm text-right tabular-nums text-foreground">
                            {formatQuantidadeBr(cat.quantidade)}
                          </TableCell>
                          <TableCell className="py-1.5 text-sm text-right tabular-nums text-foreground">
                            {fmtMoney(cat.valorItens)}
                          </TableCell>
                          <TableCell className="py-1.5 text-sm text-right tabular-nums text-foreground">
                            {fmtMoney(cat.custo)}
                          </TableCell>
                        </TableRow>
                        {open &&
                          detalhes.map((r) => (
                            <TableRow
                              key={r.id}
                              className={cn(
                                'bg-muted/30',
                                r.ignorada && 'opacity-50'
                              )}
                            >
                              <TableCell className="py-1" />
                              <TableCell className="py-1 text-xs text-muted-foreground" colSpan={2}>
                                {r.data}
                                {r.consumidor ? ` · ${r.consumidor}` : ''}
                                {r.origem === 'MANUAL' ? ' · manual' : ''}
                                {r.ignorada ? ' · ignorada' : ''}
                              </TableCell>
                              <TableCell className="py-1 text-xs text-right tabular-nums text-foreground">
                                {fmtMoney(r.valorItens)}
                              </TableCell>
                              <TableCell className="py-1 text-right">
                                {canFechar && aberto && (
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-xs"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      void setRefeicaoIgnorada(r.id, !r.ignorada);
                                    }}
                                  >
                                    {r.ignorada ? 'Restaurar' : 'Ignorar'}
                                  </Button>
                                )}
                              </TableCell>
                            </TableRow>
                          ))}
                      </Fragment>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </div>

        {canFechar && aberto && (
          <div className="rounded-md border border-border bg-card p-4 space-y-3">
            <div>
              <p className="text-base font-semibold text-foreground">
                Estoque final
              </p>
              <p className="text-xs text-muted-foreground mt-0.5">
                Aplique uma contagem concluída como estoque final do mês.
              </p>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs text-muted-foreground">Contagem</label>
              <Select
                value={contagemEscolhida || undefined}
                onValueChange={setContagemEscolhida}
              >
                <SelectTrigger className="h-9 text-sm">
                  <SelectValue placeholder="Selecionar contagem concluída…" />
                </SelectTrigger>
                <SelectContent>
                  {contagens.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.lojaNaoIdentificada
                        ? `${c.lojaNome || 'sem nome'} (loja não identificada)`
                        : `${CMV_STORE_LABELS[c.storeSlug || ''] || c.storeSlug} — ${c.lojaNome}`}{' '}
                      · {c.itensCount} itens ·{' '}
                      {new Date(c.updatedAt).toLocaleDateString('pt-BR')}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {contagens.find((c) => c.id === contagemEscolhida)
              ?.lojaNaoIdentificada && (
              <div className="space-y-1.5">
                <label className="text-xs text-muted-foreground">
                  Associar à loja
                </label>
                <Select
                  value={storeOverrideContagem || undefined}
                  onValueChange={setStoreOverrideContagem}
                >
                  <SelectTrigger className="h-9 text-sm">
                    <SelectValue placeholder="Associar à loja…" />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(CMV_STORE_LABELS).map(([s, lab]) => (
                      <SelectItem key={s} value={s}>
                        {lab}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <Button
              type="button"
              size="sm"
              disabled={!contagemEscolhida}
              onClick={() => void aplicarContagem()}
            >
              Aplicar estoque final
            </Button>
          </div>
        )}

        {loading ? (
          <div className="rounded-md border border-border overflow-hidden space-y-0">
            <Skeleton className="h-10 w-full rounded-none" />
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-8 w-full rounded-none border-t border-border" />
            ))}
          </div>
        ) : (
          <div className="overflow-auto max-h-[70vh] rounded-md border border-border">
            <table className="text-xs min-w-[1100px] w-full border-collapse">
              <thead>
                <tr className="bg-card text-muted-foreground border-b border-border">
                  <th className="sticky top-0 left-0 z-30 bg-card text-left px-2 py-2 min-w-[160px] border-r border-border">
                    Produto
                  </th>
                  {(
                    [
                      'Ini',
                      'Compras',
                      'S1',
                      'S2',
                      'S3',
                      'S4',
                      'S5',
                      'Transf. env.',
                      'Transf. rec.',
                      'Desp.',
                      'Final',
                      'Consumo',
                      'R$',
                    ] as const
                  ).map((h) => (
                    <th
                      key={h}
                      className="sticky top-0 z-20 bg-card px-2 py-2 text-right whitespace-nowrap"
                    >
                      <HeadTip label={h} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...porSecao.entries()].map(([secao, items]) => (
                  <Fragment key={secao}>
                    <tr className="bg-muted">
                      <td
                        colSpan={14}
                        className="sticky left-0 z-10 bg-muted px-2 py-1.5 text-xs font-semibold text-foreground"
                      >
                        {SECAO_LABEL[secao] || secao}
                      </td>
                    </tr>
                    {items.map((l) => {
                      const iniPendente =
                        l.estoqueInicial > 0 &&
                        l.custoOrigemInicial === 'PENDENTE';
                      const fimPendente =
                        l.estoqueFinal > 0 && l.custoOrigemFinal === 'PENDENTE';
                      const origemHint =
                        l.custoOrigemDetalheInicial ||
                        l.custoOrigemDetalheFinal ||
                        l.custoOrigemInicial ||
                        l.custoOrigemFinal;
                      const podeEditarSaldo =
                        canEditarManuais && canFechar && aberto;
                      const editIni =
                        editSaldoKey === `inicial:${l.estoqueInsumoId}`;
                      const editFim =
                        editSaldoKey === `final:${l.estoqueInsumoId}`;
                      return (
                      <tr
                        key={l.estoqueInsumoId}
                        className="border-t border-border hover:bg-muted/50"
                      >
                        <td className="sticky left-0 z-10 bg-background px-2 py-1.5 text-foreground border-r border-border max-w-[200px]">
                          <div className="truncate">{l.nome}</div>
                          {iniPendente || fimPendente ? (
                            <div className="text-xs text-muted-foreground">
                              Custo pendente
                            </div>
                          ) : origemHint ? (
                            <div className="text-xs text-muted-foreground truncate">
                              {origemHint}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {editIni ? (
                            <div className="flex flex-col items-end gap-1">
                              <Input
                                autoFocus
                                value={editSaldoQtd}
                                onChange={(e) => setEditSaldoQtd(e.target.value)}
                                placeholder="Qtd"
                                inputMode="decimal"
                                className="h-7 w-20 text-xs text-right"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void salvarEditSaldo(l.estoqueInsumoId, 'inicial');
                                  }
                                  if (e.key === 'Escape') setEditSaldoKey(null);
                                }}
                              />
                              <Input
                                value={editSaldoCusto}
                                onChange={(e) => setEditSaldoCusto(e.target.value)}
                                placeholder="Custo"
                                inputMode="decimal"
                                className="h-7 w-20 text-xs text-right"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void salvarEditSaldo(l.estoqueInsumoId, 'inicial');
                                  }
                                  if (e.key === 'Escape') setEditSaldoKey(null);
                                }}
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() =>
                                  void salvarEditSaldo(l.estoqueInsumoId, 'inicial')
                                }
                              >
                                Salvar
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-start justify-end gap-1">
                              <div className="flex flex-col items-end gap-0.5">
                                {cellNum(l.estoqueInicial)}
                                {l.custoMedioInicial != null && l.estoqueInicial > 0 ? (
                                  <span className="text-xs text-muted-foreground tabular-nums">
                                    {fmtMoney(l.custoMedioInicial)}
                                  </span>
                                ) : null}
                                {iniPendente && !podeEditarSaldo && status === 'ABERTO' && (
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder="Custo"
                                    className="h-7 w-20 text-xs text-right"
                                    onBlur={async (e) => {
                                      const raw = e.target.value.trim();
                                      if (!raw) return;
                                      const n = Number(
                                        raw.replace(/\./g, '').replace(',', '.')
                                      );
                                      if (!Number.isFinite(n) || n <= 0) return;
                                      try {
                                        await patch({
                                          action: 'set_custo_saldo',
                                          alvoCusto: 'inicial',
                                          estoqueInsumoId: l.estoqueInsumoId,
                                          custoMedio: n,
                                          motivo: 'Informado manualmente no fechamento',
                                        });
                                        await load();
                                      } catch (err) {
                                        setMsg(
                                          err instanceof Error
                                            ? err.message
                                            : 'Erro ao salvar custo'
                                        );
                                      }
                                    }}
                                  />
                                )}
                              </div>
                              {podeEditarSaldo ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-6 shrink-0"
                                  title="Editar estoque inicial"
                                  onClick={() => abrirEditSaldo('inicial', l)}
                                >
                                  <Pencil className="size-3 text-muted-foreground" />
                                </Button>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {cellNum(l.comprasQtd)}
                        </td>
                        {[1, 2, 3, 4, 5].map((s) => (
                          <td key={s} className="px-2 py-1.5 text-right">
                            {cellNum(l.comprasPorSemana[String(s)]?.qtd ?? 0)}
                          </td>
                        ))}
                        <td className="px-2 py-1.5 text-right">
                          {cellNum(l.transfEnviadaQtd, {
                            tone: 'destructive',
                          })}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {cellNum(l.transfRecebidaQtd, { tone: 'success' })}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {cellNum(l.desperdicioQtd)}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {editFim ? (
                            <div className="flex flex-col items-end gap-1">
                              <Input
                                autoFocus
                                value={editSaldoQtd}
                                onChange={(e) => setEditSaldoQtd(e.target.value)}
                                placeholder="Qtd"
                                inputMode="decimal"
                                className="h-7 w-20 text-xs text-right"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void salvarEditSaldo(l.estoqueInsumoId, 'final');
                                  }
                                  if (e.key === 'Escape') setEditSaldoKey(null);
                                }}
                              />
                              <Input
                                value={editSaldoCusto}
                                onChange={(e) => setEditSaldoCusto(e.target.value)}
                                placeholder="Custo"
                                inputMode="decimal"
                                className="h-7 w-20 text-xs text-right"
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault();
                                    void salvarEditSaldo(l.estoqueInsumoId, 'final');
                                  }
                                  if (e.key === 'Escape') setEditSaldoKey(null);
                                }}
                              />
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                className="h-7 text-xs"
                                onClick={() =>
                                  void salvarEditSaldo(l.estoqueInsumoId, 'final')
                                }
                              >
                                Salvar
                              </Button>
                            </div>
                          ) : (
                            <div className="flex items-start justify-end gap-1">
                              <div className="flex flex-col items-end gap-0.5">
                                {cellNum(l.estoqueFinal)}
                                {l.custoMedioFinal != null && l.estoqueFinal > 0 ? (
                                  <span className="text-xs text-muted-foreground tabular-nums">
                                    {fmtMoney(l.custoMedioFinal)}
                                  </span>
                                ) : null}
                                {fimPendente && !podeEditarSaldo && status === 'ABERTO' && (
                                  <Input
                                    type="text"
                                    inputMode="decimal"
                                    placeholder="Custo"
                                    className="h-7 w-20 text-xs text-right"
                                    onBlur={async (e) => {
                                      const raw = e.target.value.trim();
                                      if (!raw) return;
                                      const n = Number(
                                        raw.replace(/\./g, '').replace(',', '.')
                                      );
                                      if (!Number.isFinite(n) || n <= 0) return;
                                      try {
                                        await patch({
                                          action: 'set_custo_saldo',
                                          alvoCusto: 'final',
                                          estoqueInsumoId: l.estoqueInsumoId,
                                          custoMedio: n,
                                          motivo: 'Informado manualmente no fechamento',
                                        });
                                        await load();
                                      } catch (err) {
                                        setMsg(
                                          err instanceof Error
                                            ? err.message
                                            : 'Erro ao salvar custo'
                                        );
                                      }
                                    }}
                                  />
                                )}
                              </div>
                              {podeEditarSaldo ? (
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon"
                                  className="size-6 shrink-0"
                                  title="Editar estoque final"
                                  onClick={() => abrirEditSaldo('final', l)}
                                >
                                  <Pencil className="size-3 text-muted-foreground" />
                                </Button>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {cellNum(l.consumoQtd)}
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {cellNum(l.consumoValor, { decimals: 2 })}
                        </td>
                      </tr>
                      );
                    })}
                    {(() => {
                      const iniValor    = items.reduce((a, l) => a + l.estoqueInicial * (l.custoMedioInicial ?? 0), 0);
                      const comprasVal  = items.reduce((a, l) => a + l.comprasValor, 0);
                      const enviadoVal  = items.reduce((a, l) => a + l.transfEnviadaValor, 0);
                      const recebidoVal = items.reduce((a, l) => a + l.transfRecebidaValor, 0);
                      const finalValor  = items.reduce((a, l) => a + l.estoqueFinal * (l.custoMedioFinal ?? 0), 0);
                      const cmvValor    = items.reduce((a, l) => a + l.consumoValor, 0);
                      const sub = (v: number, cls?: string) =>
                        v !== 0 ? (
                          <td className={`px-2 py-1.5 text-right tabular-nums font-semibold ${cls ?? 'text-foreground'}`}>
                            {fmtMoney(v)}
                          </td>
                        ) : (
                          <td className="px-2 py-1.5" />
                        );
                      return (
                        <tr className="border-t-2 border-border bg-muted/40">
                          <td className="sticky left-0 z-10 bg-muted/40 px-2 py-1.5 text-xs font-semibold text-foreground border-r border-border">
                            Subtotal {SECAO_LABEL[secao] || secao}
                          </td>
                          {sub(iniValor)}
                          {sub(comprasVal)}
                          {/* S1–S5 vazio */}
                          <td className="px-2 py-1.5" />
                          <td className="px-2 py-1.5" />
                          <td className="px-2 py-1.5" />
                          <td className="px-2 py-1.5" />
                          <td className="px-2 py-1.5" />
                          {sub(enviadoVal, 'text-destructive')}
                          {sub(recebidoVal, 'text-success')}
                          {/* Desp. vazio */}
                          <td className="px-2 py-1.5" />
                          {sub(finalValor)}
                          {/* Consumo qty vazio */}
                          <td className="px-2 py-1.5" />
                          <td className="px-2 py-1.5 text-right tabular-nums font-semibold text-foreground">
                            {fmtMoney(cmvValor)}
                          </td>
                        </tr>
                      );
                    })()}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </TooltipProvider>
  );
}
