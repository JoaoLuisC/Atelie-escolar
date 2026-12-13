import { classifyByCumulative } from '../../../utils/abc';
import { addDaysToKey, addMonthsToKey, zonedDayKey, zonedMonthKey } from '../../../utils/timezone';

// Dia e mês dos gráficos são os de Brasília (M28), não os do navegador nem o
// UTC do `toISOString()`: a venda das 22:00 de 30/11 é de novembro, e o "vs
// mês anterior" do card precisa usar o mesmo mês que o servidor usou no
// "Faturamento do mês" ao lado. `now` é parâmetro para o teste fixar o relógio.

/** Data de referência do pedido: aprovação, ou criação na falta dela. */
function orderDate(order) {
  return order.completedAt || order.createdAt;
}

/** `YYYY-MM-DD` → `dd/mm`. */
function dayLabel(dayKey) {
  const [, month, day] = dayKey.split('-');
  return `${day}/${month}`;
}

/** `YYYY-MM` → nome do mês em pt-BR (`options` do `toLocaleDateString`). */
function monthLabel(monthKey, options) {
  const [year, month] = monthKey.split('-').map(Number);
  // Meio do mês em UTC, formatado em UTC: nenhum fuso consegue empurrar o
  // rótulo para o mês vizinho.
  return new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString('pt-BR', {
    ...options,
    timeZone: 'UTC',
  });
}

export function deriveApprovedOrders(orders) {
  return (orders || []).filter((order) => order.paymentStatus === 'approved');
}

export function deriveProductPerformance(products, approvedOrders) {
  const base = (products || []).map((product) => ({
    ...product,
    qty: 0,
    rev: 0,
    downloads: Number(product.downloads || 0),
  }));

  const index = Object.fromEntries(base.map((product) => [String(product.id), product]));
  for (const order of approvedOrders) {
    for (const item of order.items || []) {
      const id = String(item.id || item.productId || '');
      if (!id || !index[id]) continue;
      index[id].qty += Number(item.quantity || 0);
      index[id].rev += Number(item.price || 0) * Number(item.quantity || 0);
    }
  }

  return base.sort((a, b) => b.qty - a.qty);
}

export function deriveMonthlyComparison(approvedOrders, now = new Date()) {
  const currentMonth = zonedMonthKey(now);
  const months = [0, 1].map((offset) => {
    const key = addMonthsToKey(currentMonth, -offset);
    // Só a 1ª letra em maiúscula: o `capitalize` do CSS fazia "Setembro De 2026" (ADM-20).
    const rawLabel = monthLabel(key, { month: 'long', year: 'numeric' });
    const label = rawLabel.charAt(0).toUpperCase() + rawLabel.slice(1);
    const monthOrders = approvedOrders.filter((order) => zonedMonthKey(orderDate(order)) === key);

    const gross = monthOrders.reduce((sum, order) => sum + Number(order.totalAmount || 0), 0);
    const qty = monthOrders.length;
    const avg = qty ? gross / qty : 0;

    return { label, gross, qty, avg };
  });

  return months.reverse();
}

export function deriveComparisonDelta(monthlyComparison) {
  if (monthlyComparison.length < 2) {
    return { pct: 0, trend: 'stable' };
  }

  const prev = monthlyComparison[0].gross;
  const current = monthlyComparison[1].gross;

  if (!prev && !current) return { pct: 0, trend: 'stable' };
  // Variação a partir de zero é indefinida: "+100%" de R$ 0 para R$ 12,90
  // inventava um número (ACH-08 de 05/10). A tela mostra "Novo".
  if (!prev && current) return { pct: 0, trend: 'new' };

  const pct = ((current - prev) / prev) * 100;
  if (pct > 0.01) return { pct, trend: 'up' };
  if (pct < -0.01) return { pct, trend: 'down' };
  return { pct, trend: 'stable' };
}

export function deriveRecentOrders(orders, limit = 8) {
  const ordered = [...(orders || [])].sort((a, b) => {
    const da = new Date(a.createdAt || 0).getTime();
    const db = new Date(b.createdAt || 0).getTime();
    return db - da;
  });
  return ordered.slice(0, limit);
}

/** Soma de `totalAmount` por dia de Brasília (`YYYY-MM-DD`). */
function revenueByDay(approvedOrders) {
  const map = new Map();
  for (const order of approvedOrders || []) {
    const key = zonedDayKey(orderDate(order));
    if (!key) continue;
    map.set(key, (map.get(key) || 0) + Number(order.totalAmount || 0));
  }
  return map;
}

/** Os últimos `days` dias de Brasília, do mais antigo a hoje. */
function lastDayKeys(days, now) {
  const today = zonedDayKey(now);
  return Array.from({ length: days }, (_, index) => addDaysToKey(today, index - (days - 1)));
}

export function deriveDailyRevenue(approvedOrders, days = 7, now = new Date()) {
  const labels = [];
  const values = [];
  const map = revenueByDay(approvedOrders);

  for (const key of lastDayKeys(days, now)) {
    labels.push(dayLabel(key));
    values.push(map.get(key) || 0);
  }

  const max = Math.max(1, ...values);
  return values.map((value, index) => ({
    label: labels[index],
    value,
    // Dia sem venda fica sem barra: o piso de 6% desenhava venda onde não houve.
    pct: value > 0 ? Math.max(6, Math.round((value / max) * 100)) : 0,
  }));
}

export function deriveCategoryRevenue(products, approvedOrders, limit = 5) {
  const productCategory = {};
  for (const product of products || []) {
    productCategory[String(product.id)] = product.category || 'Sem categoria';
  }

  const buckets = {};
  for (const order of approvedOrders) {
    for (const item of order.items || []) {
      const id = String(item.id || item.productId || '');
      const category = productCategory[id] || 'Sem categoria';
      buckets[category] =
        (buckets[category] || 0) + Number(item.price || 0) * Number(item.quantity || 0);
    }
  }

  const list = Object.entries(buckets)
    .map(([category, value]) => ({ category, value }))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);

  const max = Math.max(1, ...list.map((item) => item.value), 1);
  return list.map((item) => ({
    ...item,
    pct: item.value > 0 ? Math.max(8, Math.round((item.value / max) * 100)) : 0,
  }));
}

export function deriveFaturamentoSeries(approvedOrders, monthsCount = 6, now = new Date()) {
  const months = [];
  const currentMonth = zonedMonthKey(now);

  for (let i = monthsCount - 1; i >= 0; i -= 1) {
    const key = addMonthsToKey(currentMonth, -i);
    const value = approvedOrders
      .filter((order) => zonedMonthKey(orderDate(order)) === key)
      .reduce((sum, order) => sum + Number(order.totalAmount || 0), 0);

    months.push({
      label: monthLabel(key, { month: 'short' }),
      value,
    });
  }

  // Seis meses zerados viram lista vazia, para o "Sem vendas no período." da
  // tela aparecer; e mês com R$ 0,00 fica sem barra (ADM-15) — o piso de 8% só
  // existe para uma venda pequena continuar visível ao lado de uma grande.
  if (months.every((item) => item.value <= 0)) return [];
  const max = Math.max(1, ...months.map((item) => item.value), 1);
  return months.map((item) => ({
    ...item,
    pct: item.value > 0 ? Math.max(8, Math.round((item.value / max) * 100)) : 0,
  }));
}

export function deriveTicketMedio(monthlyComparison) {
  const [prev, current] =
    monthlyComparison.length >= 2
      ? monthlyComparison
      : [{ avg: 0, qty: 0 }, monthlyComparison[0] || { avg: 0, qty: 0 }];

  const currentAvg = Number(current?.avg || 0);
  const prevAvg = Number(prev?.avg || 0);

  let pct = 0;
  let trend = 'stable';
  if (!prevAvg && currentAvg) {
    // Mesma regra de deriveComparisonDelta: a partir de zero não há percentual.
    trend = 'new';
  } else if (prevAvg) {
    pct = ((currentAvg - prevAvg) / prevAvg) * 100;
    if (pct > 0.5) trend = 'up';
    else if (pct < -0.5) trend = 'down';
  }

  return { value: currentAvg, prev: prevAvg, pct, trend, qty: Number(current?.qty || 0) };
}

export function deriveCustomerMix(users) {
  const list = Array.isArray(users) ? users : [];
  const buyers = list.filter((user) => Number(user.purchases || 0) > 0);
  const newCustomers = buyers.filter((user) => Number(user.purchases || 0) === 1).length;
  const recurring = buyers.filter((user) => Number(user.purchases || 0) >= 2).length;
  const total = buyers.length;
  const recurringPct = total ? Math.round((recurring / total) * 100) : 0;
  return {
    total,
    newCustomers,
    recurring,
    recurringPct,
    inactive: list.length - total,
  };
}

export function deriveAbcCurve(productPerformance) {
  const ranked = (productPerformance || [])
    .filter((product) => Number(product.rev || 0) > 0)
    .sort((a, b) => Number(b.rev || 0) - Number(a.rev || 0));

  const totalRevenue = ranked.reduce((sum, product) => sum + Number(product.rev || 0), 0);
  if (!totalRevenue) {
    return { totalRevenue: 0, items: [], summary: { A: 0, B: 0, C: 0 } };
  }

  let cumulative = 0;
  const items = ranked.map((product, index) => {
    const rev = Number(product.rev || 0);
    cumulative += rev;
    const cumulativePct = (cumulative / totalRevenue) * 100;
    const rank = index + 1;
    return {
      id: product.id,
      name: product.name,
      rev,
      qty: Number(product.qty || 0),
      sharePct: (rev / totalRevenue) * 100,
      cumulativePct,
      rank,
      curve: classifyByCumulative(cumulativePct, rank),
    };
  });

  const summary = items.reduce(
    (acc, item) => {
      acc[item.curve] = (acc[item.curve] || 0) + 1;
      return acc;
    },
    { A: 0, B: 0, C: 0 },
  );

  return { totalRevenue, items, summary };
}

export function deriveMonthSparkline(approvedOrders, days = 14, now = new Date()) {
  const map = revenueByDay(approvedOrders);
  return lastDayKeys(days, now).map((key) => map.get(key) || 0);
}

// Teto de faixas da vitrine. Espelho de `MAX_HOME_SECTIONS` em
// lib/store-content.js (o servidor descarta o que passar disso); a paridade é
// conferida em src/components/admin/utils/__tests__/admin-utils.test.js.
export const MAX_HOME_SECTIONS = 12;

export function parseHomeSectionsSetting(raw, categories) {
  const categoryById = new Map(
    (categories || []).map((category) => [String(category.id), category]),
  );
  // Lista salva (mesmo vazia) é a escolha da dona: o padrão só entra quando a
  // vitrine nunca foi salva. Antes, remover todas as faixas e salvar trazia de
  // volta as 3 categorias + Mais vendidos + Novidades (B8).
  if (!Array.isArray(raw?.sections)) return buildDefaultSectionsForEditor(categories);
  const sections = raw.sections;

  const parsed = sections
    .map((section) => {
      const type = String(section?.type || '').trim();
      if (!['category', 'best_sellers', 'new_arrivals'].includes(type)) return null;

      const localId = `section-${Math.random().toString(36).slice(2, 10)}`;
      const limit = Number.isFinite(Number(section?.limit))
        ? Math.max(4, Math.min(20, Number(section.limit)))
        : 8;

      if (type === 'category') {
        const categoryId = String(section?.categoryId || '').trim();
        const category = categoryById.get(categoryId);
        if (!category) return null;
        return {
          localId,
          type,
          title: String(section?.title || category.name).trim() || category.name,
          categoryId,
          limit,
          enabled: section?.enabled !== false,
        };
      }

      const defaultTitle = type === 'best_sellers' ? 'Mais vendidos' : 'Novidades';
      return {
        localId,
        type,
        title: String(section?.title || defaultTitle).trim() || defaultTitle,
        limit,
        enabled: section?.enabled !== false,
      };
    })
    .filter(Boolean);

  return parsed;
}

/** Vitrine padrão (mesma de handlers/home-sections.js) para quem nunca salvou. */
function buildDefaultSectionsForEditor(categories) {
  const defaults = (categories || [])
    .filter((category) => category.active !== false)
    .sort((a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), 'pt-BR', { sensitivity: 'base' }),
    )
    .slice(0, 3)
    .map((category) => ({
      localId: `section-${Math.random().toString(36).slice(2, 10)}`,
      type: 'category',
      title: category.name,
      categoryId: String(category.id),
      limit: 8,
      enabled: true,
    }));

  return [
    ...defaults,
    {
      localId: `section-${Math.random().toString(36).slice(2, 10)}`,
      type: 'best_sellers',
      title: 'Mais vendidos',
      limit: 8,
      enabled: true,
    },
    {
      localId: `section-${Math.random().toString(36).slice(2, 10)}`,
      type: 'new_arrivals',
      title: 'Novidades',
      limit: 8,
      enabled: true,
    },
  ];
}

export function serializeHomeSections(sections, fallbackTitle) {
  return {
    sections: sections
      .filter((section) => section.enabled !== false)
      .map((section) => ({
        type: section.type,
        title: String(section.title || '').trim() || fallbackTitle(section.type),
        categoryId: section.type === 'category' ? String(section.categoryId || '') : undefined,
        limit: Math.max(4, Math.min(20, Number(section.limit || 8))),
        enabled: true,
      }))
      .filter((section) => section.type !== 'category' || section.categoryId),
  };
}

export function getSectionDefaultTitle(type) {
  if (type === 'best_sellers') return 'Mais vendidos';
  if (type === 'new_arrivals') return 'Novidades';
  return 'Categoria';
}
