/** Chips do formulário /ocorrencias/nova. */
export const CATEGORIA_CHIP_VALUES = [
  'PEDIDO_REVIRADO',
  'FALTOU_BEBIDA',
  'FALTOU_ITEM',
  'FALTOU_NA_LOJA',
  'PEDIDO_ERRADO',
  'PEDIDO_TROCADO',
  'QUALIDADE',
  'PROBLEMAS_COM_BORDA',
  'PEDIDO_ATRASADO',
] as const;

export type CategoriaChip = (typeof CATEGORIA_CHIP_VALUES)[number];
export type CategoriaOcorrenciaValor = CategoriaChip | 'OUTROS';

export const CATEGORIA_LABELS: Record<CategoriaOcorrenciaValor, string> = {
  PEDIDO_ATRASADO: 'Pedido atrasado',
  PEDIDO_REVIRADO: 'Pedido revirado',
  FALTOU_BEBIDA: 'Faltou bebida',
  FALTOU_ITEM: 'Faltou item',
  FALTOU_NA_LOJA: 'Faltou na loja',
  PEDIDO_ERRADO: 'Pedido errado',
  PEDIDO_TROCADO: 'Pedido trocado',
  QUALIDADE: 'Problema com qualidade',
  PROBLEMAS_COM_BORDA: 'Problemas com borda',
  OUTROS: 'Outros',
};

/** Ordem da Central / ata: atrasado primeiro; Outros por último. */
export const TODAS_CATEGORIAS: CategoriaOcorrenciaValor[] = [
  'PEDIDO_ATRASADO',
  'PEDIDO_REVIRADO',
  'FALTOU_BEBIDA',
  'FALTOU_ITEM',
  'FALTOU_NA_LOJA',
  'PEDIDO_ERRADO',
  'PEDIDO_TROCADO',
  'QUALIDADE',
  'PROBLEMAS_COM_BORDA',
  'OUTROS',
];

function isChip(value: string): value is CategoriaChip {
  return (CATEGORIA_CHIP_VALUES as readonly string[]).includes(value);
}

export function categoriaLabel(value: string): string {
  return CATEGORIA_LABELS[value as CategoriaOcorrenciaValor] ?? value;
}

export function resolverCategorias(
  enviadas: string[],
  descricao: string,
):
  | { ok: true; categorias: CategoriaOcorrenciaValor[] }
  | { ok: false; error: string } {
  const unique = [...new Set(enviadas)];
  const unknown = unique.filter((c) => c !== 'OUTROS' && !isChip(c));
  if (unknown.length > 0) {
    return { ok: false, error: 'Categoria inválida' };
  }

  const chips = unique.filter(isChip);
  const hasOutros = unique.includes('OUTROS');

  if (chips.length > 0 && hasOutros) {
    return {
      ok: false,
      error: 'OUTROS não pode ser enviado junto com outras categorias',
    };
  }

  if (chips.length === 0) {
    if (descricao.trim().length < 10) {
      return {
        ok: false,
        error: 'Descrição deve ter pelo menos 10 caracteres',
      };
    }
    return { ok: true, categorias: ['OUTROS'] };
  }

  if (chips.includes('QUALIDADE') && descricao.trim().length < 10) {
    return {
      ok: false,
      error: 'Descreva o problema de qualidade (mín. 10 caracteres)',
    };
  }

  return { ok: true, categorias: chips };
}
