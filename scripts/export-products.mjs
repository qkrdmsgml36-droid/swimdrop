// SWIM DROP — 여러 브랜드 공식몰 상품 자동 수집
// - Shopify 공식몰: /products.json (공개 피드)
// - Cafe24 공식몰: /sitemap.xml + 상품 상세 페이지 메타태그
// - 나이키: 공식 카테고리 페이지에 서버 렌더링된 상품 JSON
//
// 실행: node scripts/export-products.mjs
// 결과: data/products.json (사이트가 읽는 파일)

import { mkdir, readFile, writeFile } from 'node:fs/promises';

const DATA_PATH = 'data/products.json';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const NEW_DAYS = 7;          // 이 기간 안에 처음 본 상품 = 신상
const CACHE_HOURS = 12;       // 상세 정보 재사용 시간(수집 부하 절감)

const BRANDS = [
  {
    key: 'jolyn',
    name: '졸린',
    type: 'shopify',
    base: 'https://jolyn.com',
    url: 'https://jolyn.com/',
    source: 'jolyn.com (글로벌 공식몰)',
    currency: 'USD',
    limit: 48,
  },
  {
    key: 'jadeswim',
    name: '제이드',
    type: 'shopify',
    base: 'https://jadeswim.com',
    url: 'https://jadeswim.com/',
    source: 'jadeswim.com (공식몰)',
    currency: 'USD',
    limit: 40,
  },
  {
    key: 'nike',
    name: '나이키',
    type: 'nike',
    base: 'https://www.nike.com',
    url: 'https://www.nike.com/kr/',
    source: 'nike.com/kr (공식 사이트)',
    currency: 'KRW',
    limit: 48,
    categories: [
      'https://www.nike.com/kr/w/surf-swimwear-q3un',
      'https://www.nike.com/kr/w/swimming-3c2dj',
    ],
  },
  {
    key: 'keelow',
    name: '키로우',
    type: 'cafe24',
    base: 'https://keelow.co.kr',
    url: 'https://keelow.co.kr/',
    source: 'keelow.co.kr (공식몰)',
    currency: 'KRW',
    limit: 36,
  },
  {
    key: 'pooltime',
    name: '풀타임',
    type: 'cafe24',
    base: 'https://pooltime.kr',
    url: 'https://pooltime.kr/',
    source: 'pooltime.kr (공식몰)',
    currency: 'KRW',
    limit: 36,
  },
  {
    key: 'lemango',
    name: '르망고',
    type: 'cafe24',
    base: 'https://lemangokorea.com',
    url: 'https://lemangokorea.com/',
    source: 'lemangokorea.com (공식몰)',
    currency: 'KRW',
    limit: 36,
  },
];

// ---------------------------------------------------------------- 유틸

function log(...args) {
  console.log(...args);
}

async function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function request(url, { attempts = 3, timeout = 25000 } = {}) {
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        headers: {
          'user-agent': UA,
          accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
          'accept-language': 'ko-KR,ko;q=0.9,en;q=0.8',
        },
        signal: AbortSignal.timeout(timeout),
        redirect: 'follow',
      });

      if (response.ok) return response;

      lastError = new Error(`HTTP ${response.status}`);

      if (![408, 429, 500, 502, 503, 504].includes(response.status)) break;
    } catch (error) {
      lastError = error;
    }

    if (attempt < attempts) await sleep(attempt * 2500);
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function getText(url, options) {
  return (await request(url, options)).text();
}

async function getJSON(url, options) {
  const text = await getText(url, options);
  return JSON.parse(text);
}

function absolute(url, base) {
  if (!url) return '';
  const value = String(url).replaceAll('&amp;', '&').trim();
  if (value.startsWith('//')) return `https:${value}`;
  if (value.startsWith('/')) return `${base}${value}`;
  if (/^https?:\/\//i.test(value)) return value;
  return '';
}

function cleanImage(url, base) {
  const resolved = absolute(url, base);
  if (!resolved) return '';
  if (/logo|placeholder|no[-_]?image|blank\.(gif|png)/i.test(resolved)) return '';
  return resolved;
}

function parsePriceValue(value) {
  if (value === null || value === undefined || value === '') return '';
  const number = Number(String(value).replace(/[^0-9.]/g, ''));
  return Number.isFinite(number) ? String(number) : '';
}

// "productGroupings": [...] 처럼 문자열 안에 큰 JSON 배열이 들어있는 경우 추출
function extractJsonArray(html, marker) {
  const at = html.indexOf(marker);
  if (at < 0) return null;

  const start = html.indexOf('[', at);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < html.length; i++) {
    const ch = html[i];

    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }

    if (ch === '"') inString = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(html.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

// ---------------------------------------------------------------- Shopify

async function collectShopify(brand) {
  const products = new Map();

  for (let page = 1; page <= 30; page++) {
    const data = await getJSON(
      `${brand.base}/products.json?limit=250&page=${page}`,
    );

    const list = Array.isArray(data.products) ? data.products : [];
    for (const product of list) {
      if (product?.id && product?.handle) {
        products.set(String(product.id), product);
      }
    }

    log(`  · ${brand.name} 페이지 ${page}: ${list.length}개`);
    if (list.length < 250) break;
  }

  const newest = [...products.values()]
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))
    .slice(0, brand.limit);

  return newest.map(product => {
    const variants = product.variants || [];
    const image =
      cleanImage(product.images?.[0]?.src, brand.base) ||
      cleanImage(product.featured_image, brand.base) ||
      cleanImage(product.variants?.[0]?.featured_image, brand.base);

    return {
      id: `${brand.key}_${product.id}`,
      brand: brand.name,
      name: product.title || '',
      image,
      price: parsePriceValue(variants[0]?.price),
      currency: brand.currency,
      available: variants.some(variant => variant.available) || false,
      url: `${brand.base}/products/${product.handle}`,
      createdAt: product.created_at || null,
      source: brand.source,
    };
  });
}

// ---------------------------------------------------------------- Cafe24

async function collectCafe24(brand, cache, limitWanted) {
  const xml = await getText(`${brand.base}/sitemap.xml`);

  const found = new Map();
  const pattern = /<loc>([^<]+)<\/loc>\s*(?:<lastmod>([^<]*)<\/lastmod>)?/g;

  for (const match of xml.matchAll(pattern)) {
    const url = match[1];
    const lastmod = match[2] || null;
    const product = url.match(/\/product\/([^/]+)\/(\d+)\/?$/);
    if (!product) continue;
    const id = product[2];
    if (!found.has(id)) {
      found.set(id, {
        id,
        url,
        slug: product[1],
        lastmod,
      });
    }
  }

  const candidates = [...found.values()]
    .sort((a, b) => Number(b.id) - Number(a.id))
    .slice(0, limitWanted);

  log(`  · ${brand.name} 사이트맵 상품 ${found.size}개 → 최신 ${candidates.length}개 확인`);

  const items = [];

  for (const candidate of candidates) {
    const key = `${brand.key}_${candidate.id}`;
    const cached = cache.get(key);

    const cacheUsable =
      cached &&
      cached.checkedAt &&
      Date.now() - Date.parse(cached.checkedAt) < CACHE_HOURS * 3600 * 1000 &&
      cached.name &&
      cached.price !== undefined;

    if (cacheUsable) {
      items.push({
        ...cached,
        source: brand.source,
      });
      continue;
    }

    try {
      const html = await getText(candidate.url);
      const meta = parseCafe24Product(html, candidate, brand);
      items.push(meta);
      await sleep(350);
    } catch (error) {
      log(`  ! ${brand.name} ${candidate.id}: ${error.message}`);

      if (cached) {
        items.push({ ...cached, source: brand.source });
      }
    }
  }

  return items;
}

function parseCafe24Product(html, candidate, brand) {
  const og = property => {
    const match =
      html.match(
        new RegExp(
          `<meta[^>]*property=["']${property}["'][^>]*content=["']([^"']*)["']`,
          'i',
        ),
      ) ||
      html.match(
        new RegExp(
          `<meta[^>]*content=["']([^"']*)["'][^>]*property=["']${property}["']`,
          'i',
        ),
      );
    return match ? decodeHtml(match[1]) : '';
  };

  // 상품명: 카페24 스킨이 넣어주는 product_name 변수가 가장 정확하다
  const siteName = og('og:site_name');
  let title = og('og:title');

  if (siteName && title.endsWith(siteName)) {
    title = title.slice(0, -siteName.length).replace(/[\s\-|]+$/, '');
  }

  const nameVar = html.match(/var product_name = '([^']*)'/);
  if (nameVar && nameVar[1].trim().length > 1) {
    title = decodeHtml(nameVar[1]).trim();
  }

  title = title.replace(/\s{2,}/g, ' ').trim();

  const optionPattern = /<li[^>]*class="([^"]*)"[^>]*option_value="/g;
  let totalOptions = 0;
  let soldOutOptions = 0;
  for (const match of html.matchAll(optionPattern)) {
    totalOptions++;
    if (/ec-product-soldout/.test(match[1])) soldOutOptions++;
  }

  const priceText = html.match(
    /id="span_product_price_text"[^>]*>([^<]*)</,
  );
  const price =
    parsePriceValue(priceText?.[1]) ||
    parsePriceValue(og('product:sale_price:amount')) ||
    parsePriceValue(og('product:price:amount'));

  const fallbackName = decodeURIComponent(candidate.slug)
    .replace(/[-_]+/g, ' ')
    .replace(/\s*\d{3,}$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return {
    id: `${brand.key}_${candidate.id}`,
    brand: brand.name,
    name: !title || title.length < 2 || title === siteName ? fallbackName : title,
    image: cleanImage(og('og:image'), brand.base),
    price,
    currency: og('product:price:currency') || brand.currency,
    available:
      totalOptions === 0 ? true : soldOutOptions < totalOptions,
    url: candidate.url,
    createdAt: null,
    source: brand.source,
    checkedAt: new Date().toISOString(),
  };
}

function decodeHtml(value) {
  return String(value || '')
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ');
}

// ---------------------------------------------------------------- 나이키

async function collectNike(brand) {
  const items = new Map();

  for (const categoryUrl of brand.categories) {
    const html = await getText(categoryUrl);
    const groupings = extractJsonArray(html, '"productGroupings"');

    if (!Array.isArray(groupings)) {
      throw new Error(`상품 목록을 찾지 못했습니다: ${categoryUrl}`);
    }

    let count = 0;
    for (const grouping of groupings) {
      for (const product of grouping.products || []) {
        const code = product.productCode;
        if (!code || items.has(code)) continue;

        const price = product.prices?.currentPrice;
        const url = product.pdpUrl?.url || '';
        if (!url) continue;

        items.set(code, {
          id: `${brand.key}_${code}`,
          brand: brand.name,
          name: [product.copy?.title, product.copy?.subTitle]
            .filter(Boolean)
            .join(' '),
          image: cleanImage(product.colorwayImages?.squarishURL, brand.base || ''),
          price: price === undefined ? '' : String(price),
          currency: product.prices?.currency || brand.currency,
          available: null,
          url,
          createdAt: null,
          newUntil: product.isNewUntil || null,
          source: brand.source,
        });
        count++;
      }
    }

    log(`  · ${brand.name} ${categoryUrl.split('/').pop()}: ${count}개`);
    await sleep(500);
  }

  return [...items.values()].slice(0, brand.limit);
}

// ---------------------------------------------------------------- 수집 실행

async function loadPrevious() {
  try {
    const raw = await readFile(DATA_PATH, 'utf8');
    const data = JSON.parse(raw);
    return {
      products: Array.isArray(data.products) ? data.products : [],
      brands: Array.isArray(data.brands) ? data.brands : [],
      updatedAt: data.updatedAt || null,
    };
  } catch {
    return { products: [], brands: [], updatedAt: null };
  }
}

async function main() {
  log('🏊 SWIM DROP 브랜드 상품 수집 시작');
  log(`브랜드: ${BRANDS.map(brand => brand.name).join(' · ')}`);

  const previous = await loadPrevious();
  const cache = new Map(previous.products.map(item => [item.id, item]));
  const firstSeen = new Map(
    previous.products.map(item => [item.id, item.firstSeenAt || null]),
  );
  const previousBrands = new Map(
    previous.brands.map(brand => [brand.name, brand]),
  );
  const startedAt = new Date().toISOString();

  const collected = [];
  const statuses = [];

  for (const brand of BRANDS) {
    try {
      let items = [];

      if (brand.type === 'shopify') items = await collectShopify(brand);
      else if (brand.type === 'cafe24')
        items = await collectCafe24(brand, cache, brand.limit);
      else if (brand.type === 'nike') items = await collectNike(brand);

      log(`✅ ${brand.name}: ${items.length}개`);

      collected.push(...items);
      statuses.push({
        key: brand.key,
        name: brand.name,
        url: brand.url,
        source: brand.source,
        status: items.length > 0 ? 'live' : 'empty',
        count: items.length,
        // 이 브랜드를 처음 수집한 시각. 이보다 뒤에 처음 보인 상품만 "신상"으로 표시한다.
        baselineAt: previousBrands.get(brand.name)?.baselineAt || startedAt,
        message:
          items.length > 0
            ? `${items.length}개 상품 자동 수집`
            : '이번 수집에서 상품을 찾지 못했습니다',
      });
    } catch (error) {
      log(`❌ ${brand.name} 실패: ${error.message}`);

      // 실패한 브랜드는 지난 데이터를 그대로 유지한다
      const fallback = previous.products.filter(
        item => item.brand === brand.name,
      );

      collected.push(...fallback);

      statuses.push({
        key: brand.key,
        name: brand.name,
        url: brand.url,
        source: brand.source,
        status: fallback.length ? 'stale' : 'error',
        count: fallback.length,
        baselineAt: previousBrands.get(brand.name)?.baselineAt || startedAt,
        message: fallback.length
          ? `이번 수집 실패 — 지난 데이터 유지 (${error.message})`
          : `수집 실패 (${error.message})`,
      });
    }
  }

  const now = Date.now();
  const seen = new Set();
  const products = [];
  const baselineByBrand = new Map(
    statuses.map(brand => [brand.name, brand.baselineAt]),
  );

  for (const item of collected) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);

    const known = firstSeen.get(item.id);
    const firstSeenAt = known || new Date(now).toISOString();

    let isNew;
    if (item.createdAt) {
      isNew = (now - Date.parse(item.createdAt)) / 86400000 <= NEW_DAYS;
    } else {
      // 생성일을 알 수 없는 브랜드는 '그 브랜드를 처음 수집한 뒤에 새로 나타난 상품'만 신상으로 본다.
      const baseline = Date.parse(baselineByBrand.get(item.brand) || startedAt);
      isNew =
        Date.parse(firstSeenAt) > baseline + 60000 &&
        (now - Date.parse(firstSeenAt)) / 86400000 <= NEW_DAYS;
    }

    products.push({
      ...item,
      firstSeenAt,
      isNew,
      checkedAt: item.checkedAt || new Date(now).toISOString(),
    });
  }

  const brandOrder = new Map(BRANDS.map((brand, index) => [brand.name, index]));

  // 브랜드 순서만 맞추고, 브랜드 안에서는 수집기가 정한 최신순을 그대로 둔다
  products.sort(
    (a, b) => (brandOrder.get(a.brand) ?? 99) - (brandOrder.get(b.brand) ?? 99),
  );

  const payload = {
    updatedAt: new Date().toISOString(),
    brands: statuses,
    products,
  };

  await mkdir('data', { recursive: true });
  await writeFile(DATA_PATH, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  log('-----------------------');
  for (const item of statuses) {
    log(`${item.status === 'live' ? '🟢' : item.status === 'stale' ? '🟡' : '🔴'} ${item.name}: ${item.message}`);
  }
  log('전체 상품:', products.length);
  log('신상 표시:', products.filter(item => item.isNew).length);
  log('이미지 확보:', products.filter(item => item.image).length);
  log('SWIM DROP 상품 데이터 생성 완료');
}

main().catch(error => {
  console.error('수집 실패:', error);
  process.exit(1);
});
