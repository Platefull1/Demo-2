import fs from 'fs';

const data = JSON.parse(fs.readFileSync('tmp/audit-canvas-data.json', 'utf8'));
const canvasPath =
  'C:/Users/User/.cursor/projects/c-Users-User-drin-platform/canvases/cmv-custo-medio-auditoria.canvas.tsx';

const src = `import {
  Callout,
  Card,
  CardBody,
  CardHeader,
  Divider,
  Grid,
  H1,
  H2,
  H3,
  Pill,
  Row,
  Stack,
  Stat,
  Table,
  Text,
  useCanvasState,
} from 'cursor/canvas';

const DATA = ${JSON.stringify(data)} as const;

type RowData = (typeof DATA.rows)[number];

const LOJAS = ['Todas', ...Array.from(new Set(DATA.rows.map((r) => r.loja)))];
const MESES = ['Todos', ...Array.from(new Set(DATA.rows.map((r) => r.mes)))];

function mesLabel(m: string) {
  if (m === 'Todos') return m;
  const [, mm] = m.split('-');
  const nomes = ['', 'Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const y = m.slice(0, 4);
  return \`\${nomes[Number(mm)]} \${y}\`;
}

function toCells(r: RowData, detalhado = false): string[] {
  const base = [
    r.tipo,
    r.loja,
    mesLabel(r.mes),
    r.produto,
    r.platefull,
    r.referencia,
    r.delta,
    r.origem,
    r.suspeita || '',
  ];
  if (!detalhado) return base;
  return [r.tipo, r.produto, r.platefull, r.referencia, r.delta, r.origem, r.detalhe];
}

function toneOf(r: RowData): 'danger' | 'warning' | undefined {
  if (r.suspeita) return 'danger';
  if (r.tipo === 'A' || r.produto === 'CEBOLA CROCANTE') return 'warning';
  return undefined;
}

export default function CmvCustoMedioAuditoria() {
  const [loja, setLoja] = useCanvasState('loja', 'Todas');
  const [mes, setMes] = useCanvasState('mes', 'Todos');
  const [soSuspeitas, setSoSuspeitas] = useCanvasState('soSuspeitas', false);

  const filtered = DATA.rows.filter((r) => {
    if (loja !== 'Todas' && r.loja !== loja) return false;
    if (mes !== 'Todos' && r.mes !== mes) return false;
    if (soSuspeitas && !r.suspeita) return false;
    return true;
  });

  const sem = DATA.sem.filter((r) => {
    if (loja !== 'Todas' && r.loja !== loja) return false;
    if (mes !== 'Todos' && r.mes !== mes) return false;
    return true;
  });

  const counts = {
    a: filtered.filter((r) => r.tipo === 'A').length,
    b: filtered.filter((r) => r.tipo === 'B').length,
    sus: filtered.filter((r) => r.suspeita).length,
  };

  const sections: Array<{ loja: string; mes: string }> = [
    { loja: 'Ahú', mes: '2026-10' },
    { loja: 'Uberaba', mes: '2026-10' },
    { loja: 'Uberaba', mes: '2026-11' },
  ];

  return (
    <Stack gap={20}>
      <Stack gap={6}>
        <H1>Auditoria de custo médio — CMV Real</H1>
        <Text tone="secondary">
          Read-only · produção · tol. R$ {DATA.tol.toFixed(2).replace('.', ',')} · gerado{' '}
          {new Date(DATA.geradoEm).toLocaleString('pt-BR')}
        </Text>
      </Stack>

      <Callout tone="info" title="Criterio (somente leitura)">
        Escopo: saldos com quantidade final &gt; 0. Tipo A = tem compra na loja no mes e o custo na
        Platefull difere da media ponderada dessas compras. Tipo B = sem compra na loja; compara com
        a media do grupo no mesmo mes (heranca tipica do mes anterior). Exemplo: CEBOLA CROCANTE
        Uberaba/nov = Platefull R$ 39,80 vs media Ahu R$ 39,00.
      </Callout>

      <Callout tone="warning" title="Atencao: unidade / fator">
        Stella Artois Lata (Uberaba nov) tem delta enorme porque a NF do Ahu entrou como caixa (UN ~
        R$ 39) e o saldo da Uberaba esta por lata (~ R$ 3,69). Nao tratar como media errada sem
        revisar fator de conversao.
      </Callout>

      <Grid columns={4} gap={12}>
        <Stat value={String(DATA.resumo.AB)} label="Divergencias A+B" />
        <Stat value={String(DATA.resumo.A)} label="Tipo A (media loja)" tone="warning" />
        <Stat value={String(DATA.resumo.B)} label="Tipo B (media grupo)" />
        <Stat value={String(DATA.resumo.semCusto)} label="Sem custo (null)" tone="danger" />
      </Grid>

      <Row gap={8} wrap>
        {LOJAS.map((l) => (
          <Pill key={l} active={loja === l} onClick={() => setLoja(l)}>
            {l}
          </Pill>
        ))}
      </Row>
      <Row gap={8} wrap>
        {MESES.map((m) => (
          <Pill key={m} active={mes === m} onClick={() => setMes(m)}>
            {mesLabel(m)}
          </Pill>
        ))}
        <Pill active={soSuspeitas} onClick={() => setSoSuspeitas(!soSuspeitas)}>
          So suspeita unidade
        </Pill>
      </Row>

      <Text tone="secondary">
        Filtro: {counts.a} tipo A · {counts.b} tipo B · {counts.sus} suspeita unidade · {sem.length}{' '}
        sem custo
      </Text>

      <H2>Divergencias de valor medio</H2>
      <Text tone="secondary" size="small">
        Fonte: saldo CMV vs compras NFe/manual · Ahu e Uberaba · 2026-09 a 2026-11
      </Text>
      <Table
        stickyHeader
        striped
        headers={['Tipo', 'Loja', 'Mes', 'Produto', 'Platefull', 'Referencia', 'Delta', 'Origem', 'Unid.?']}
        columnAlign={['left', 'left', 'left', 'left', 'right', 'right', 'right', 'left', 'left']}
        rows={filtered.map((r) => toCells(r))}
        rowTone={filtered.map((r) => toneOf(r))}
        emptyMessage="Nenhuma divergencia no filtro"
      />

      <H2>Detalhe por loja x mes</H2>
      {sections.map((sec) => {
        const subset = DATA.rows.filter((r) => r.loja === sec.loja && r.mes === sec.mes);
        if (!subset.length) return null;
        if (loja !== 'Todas' && loja !== sec.loja) return null;
        if (mes !== 'Todos' && mes !== sec.mes) return null;
        return (
          <Card
            key={\`\${sec.loja}|\${sec.mes}\`}
            collapsible
            defaultOpen={sec.loja === 'Uberaba' && sec.mes === '2026-11'}
          >
            <CardHeader
              trailing={
                <Text tone="secondary" size="small">
                  {subset.length} itens
                </Text>
              }
            >
              {sec.loja} · {mesLabel(sec.mes)}
            </CardHeader>
            <CardBody>
              <Table
                striped
                headers={['T', 'Produto', 'Platefull', 'Ref.', 'Delta', 'Origem', 'Detalhe origem']}
                columnAlign={['left', 'left', 'right', 'right', 'right', 'left', 'left']}
                rows={subset.map((r) => toCells(r, true))}
                rowTone={subset.map((r) => toneOf(r))}
              />
            </CardBody>
          </Card>
        );
      })}

      <H2>Sem custo preenchido (qtd &gt; 0)</H2>
      <Text tone="secondary">
        Estoque final positivo e custoMedio null — sem compra loja/grupo no mes para calcular media.
      </Text>
      <Table
        striped
        headers={['Loja', 'Mes', 'Produto', 'Qtd final']}
        columnAlign={['left', 'left', 'left', 'right']}
        rows={sem.map((r) => [r.loja, mesLabel(r.mes), r.produto, r.qtd])}
        emptyMessage="Nenhum item sem custo no filtro"
      />

      <Divider />
      <H3>Notas</H3>
      <Stack gap={8}>
        <Text>
          Uberaba out/2026 ainda tem {DATA.pendente['Uberaba|2026-10'] ?? 0} saldos com origem
          PENDENTE e numero preenchido (fora da tabela A/B). Nao entram como media errada, mas
          pedem revisao de origem.
        </Text>
        <Text tone="secondary">
          Arquivos brutos: tmp/audit-custo-medio-divergencias.csv e .json — nenhuma gravacao foi
          feita.
        </Text>
      </Stack>
    </Stack>
  );
}
`;

fs.writeFileSync(canvasPath, src);
console.log('wrote', canvasPath, 'chars', src.length);
