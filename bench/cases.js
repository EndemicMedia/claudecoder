/**
 * Benchmark requests. Each has the files the model sees, the request, and a test
 * the model never sees, which decides whether the change is right.
 */
const test = body => `const assert = require('assert');\n${body}\nconsole.log('ok');\n`;
const lib = (name, code) => ({ [`${name}.js`]: code });
const use = (name, names) => `const { ${names} } = require('./${name}');`;

module.exports = [
  {
    name: 'off-by-one pagination',
    files: lib('page', "function page(items, number, size) {\n  const start = number * size;\n  return items.slice(start, start + size);\n}\nmodule.exports = { page };\n"),
    request: 'page() treats pages as starting at 0, but callers pass 1 for the first page. Fix it. Page numbers below 1 should give the first page.',
    test: test(`${use('page', 'page')}\nassert.deepStrictEqual(page([1,2,3,4,5], 1, 2), [1,2]);\nassert.deepStrictEqual(page([1,2,3,4,5], 3, 2), [5]);\nassert.deepStrictEqual(page([1,2,3], 0, 2), [1,2]);`)
  },
  {
    name: 'money rounding',
    files: lib('money', "function total(prices) {\n  return prices.reduce((sum, p) => sum + p, 0);\n}\nmodule.exports = { total };\n"),
    request: 'total() of prices in dollars shows floating point noise such as 0.30000000000000004. Return the sum exact to the cent.',
    test: test(`${use('money', 'total')}\nassert.strictEqual(total([0.1, 0.2]), 0.3);\nassert.strictEqual(total([1.005, 2.1, 3.2]) , 6.31);\nassert.strictEqual(total([]), 0);`)
  },
  {
    name: 'debounce',
    files: lib('timing', 'module.exports = {};\n'),
    request: 'Add debounce(fn, ms) to timing.js: calls are delayed until ms pass with no new call, and fn gets the arguments of the last call. Also give the returned function a cancel() method.',
    test: test(`${use('timing', 'debounce')}\nlet got = [];\nconst d = debounce(v => got.push(v), 20);\nd(1); d(2); d(3);\nsetTimeout(() => { assert.deepStrictEqual(got, [3]); d(4); d.cancel(); setTimeout(() => assert.deepStrictEqual(got, [3]), 60); }, 60);`)
  },
  {
    name: 'deep equal',
    files: lib('equal', "function equal(a, b) {\n  return JSON.stringify(a) === JSON.stringify(b);\n}\nmodule.exports = { equal };\n"),
    request: 'equal() says two objects with the same keys in a different order are unequal, and treats NaN as equal to null. Make it a real deep equality for plain objects, arrays and primitives.',
    test: test(`${use('equal', 'equal')}\nassert.ok(equal({a:1,b:[2,{c:3}]}, {b:[2,{c:3}],a:1}));\nassert.ok(equal(NaN, NaN));\nassert.ok(!equal(NaN, null));\nassert.ok(!equal([1,2], {0:1,1:2}));\nassert.ok(!equal({a:undefined}, {}));`)
  },
  {
    name: 'csv parsing',
    files: lib('csv', "function parseLine(line) {\n  return line.split(',');\n}\nmodule.exports = { parseLine };\n"),
    request: 'parseLine must handle quoted fields: commas inside quotes, and doubled quotes as a literal quote.',
    test: test(`${use('csv', 'parseLine')}\nassert.deepStrictEqual(parseLine('a,"b,c",d'), ['a','b,c','d']);\nassert.deepStrictEqual(parseLine('"say ""hi""",x'), ['say "hi"','x']);\nassert.deepStrictEqual(parseLine('a,,'), ['a','','']);`)
  },
  {
    name: 'lru cache',
    files: lib('cache', 'module.exports = {};\n'),
    request: 'Add a class LRU to cache.js with constructor(capacity), get(key) and set(key, value). Reading or writing a key makes it the most recently used; the least recently used is dropped when full.',
    test: test(`${use('cache', 'LRU')}\nconst c = new LRU(2);\nc.set('a',1); c.set('b',2); c.get('a'); c.set('c',3);\nassert.strictEqual(c.get('b'), undefined);\nassert.strictEqual(c.get('a'), 1);\nc.set('a', 9); c.set('d', 4);\nassert.strictEqual(c.get('a'), 9);\nassert.strictEqual(c.get('c'), undefined);`)
  },
  {
    name: 'async concurrency',
    files: lib('pool', "async function mapAll(items, fn) {\n  return Promise.all(items.map(fn));\n}\nmodule.exports = { mapAll };\n"),
    request: 'Give mapAll a third argument, limit (default 4): never run more than limit calls at once, keep results in input order, and reject if any call rejects.',
    test: test(`${use('pool', 'mapAll')}\nlet now = 0, peak = 0;\nconst f = async v => { peak = Math.max(peak, ++now); await new Promise(r => setTimeout(r, 30 - v * 3)); now--; return v * 2; };\n(async () => { assert.deepStrictEqual(await mapAll([1,2,3,4,5], f, 2), [2,4,6,8,10]); assert.strictEqual(peak, 2); assert.deepStrictEqual(await mapAll([], f, 2), []); await assert.rejects(mapAll([1], async () => { throw new Error('x'); })); })().catch(e => { console.error(e); process.exit(1); });`)
  },
  {
    name: 'path traversal',
    files: lib('files', "const path = require('path');\nfunction resolve(root, name) {\n  return path.join(root, name);\n}\nmodule.exports = { resolve };\n"),
    request: 'resolve() lets a name such as ../../etc/passwd escape the root. Throw an Error for any name that would resolve outside root.',
    test: test(`${use('files', 'resolve')}\nassert.strictEqual(resolve('/srv/data', 'a/b.txt'), '/srv/data/a/b.txt');\nassert.throws(() => resolve('/srv/data', '../x'));\nassert.throws(() => resolve('/srv/data', 'a/../../data2/x'));\nassert.strictEqual(resolve('/srv/data', '..a'), '/srv/data/..a');`)
  },
  {
    name: 'two-file refactor',
    files: {
      'config.js': "module.exports = { TAX: 0.2 };\n",
      'cart.js': "function total(items) {\n  return items.reduce((s, i) => s + i.price * i.qty, 0) * 1.2;\n}\nmodule.exports = { total };\n"
    },
    request: 'cart.js hard-codes the tax rate. Use TAX from config.js, and let total(items, rate) override it.',
    test: test(`${use('cart', 'total')}\nconst cfg = require('./config');\nassert.strictEqual(total([{price:10,qty:1}]), 12);\nassert.strictEqual(total([{price:10,qty:1}], 0), 10);\ncfg.TAX = 0.5;\nassert.ok([12, 15].includes(total([{price:10,qty:1}])));`)
  },
  {
    name: 'roman numerals',
    files: lib('roman', 'module.exports = {};\n'),
    request: 'Add toRoman(n) for 1 to 3999 and fromRoman(s). Throw a RangeError for numbers outside that range.',
    test: test(`${use('roman', 'toRoman, fromRoman')}\nassert.strictEqual(toRoman(1999), 'MCMXCIX');\nassert.strictEqual(toRoman(4), 'IV');\nassert.strictEqual(fromRoman('MMXXVII'), 2027);\nassert.throws(() => toRoman(0), RangeError);\nassert.throws(() => toRoman(4000), RangeError);`)
  },
  {
    name: 'event emitter leak',
    files: lib('emitter', "class Emitter {\n  constructor() { this.handlers = {}; }\n  on(name, fn) { (this.handlers[name] ||= []).push(fn); }\n  once(name, fn) { this.on(name, fn); }\n  off(name, fn) { this.handlers[name] = (this.handlers[name] || []).filter(h => h !== fn); }\n  emit(name, value) { (this.handlers[name] || []).forEach(h => h(value)); }\n}\nmodule.exports = { Emitter };\n"),
    request: 'once() runs the handler every time. Make it run once, and make off() able to remove a handler added with once().',
    test: test(`${use('emitter', 'Emitter')}\nconst e = new Emitter(); let n = 0; const f = () => n++;\ne.once('a', f); e.once('a', f); e.emit('a'); e.emit('a');\nassert.strictEqual(n, 2);\ne.once('b', f); e.off('b', f); e.emit('b');\nassert.strictEqual(n, 2);\nlet m = 0; e.once('c', () => m++); e.on('c', () => m++); e.emit('c'); assert.strictEqual(m, 2);`)
  },
  {
    name: 'group by',
    files: lib('group', 'module.exports = {};\n'),
    request: "Add groupBy(list, key) where key is a property name or a function. It must work for group names such as 'constructor' and '__proto__', and return a Map.",
    test: test(`${use('group', 'groupBy')}\nconst g = groupBy([{t:'constructor'},{t:'__proto__'},{t:'constructor'}], 't');\nassert.ok(g instanceof Map);\nassert.strictEqual(g.get('constructor').length, 2);\nassert.strictEqual(g.get('__proto__').length, 1);\nassert.deepStrictEqual(groupBy([1,2,3], n => n % 2).get(1), [1,3]);`)
  },
  {
    name: 'duration format',
    files: lib('duration', "function format(seconds) {\n  return seconds + 's';\n}\nmodule.exports = { format };\n"),
    request: "Format seconds as '1h 2m 3s', leaving out zero parts. Zero gives '0s'. Negative values get a leading minus.",
    test: test(`${use('duration', 'format')}\nassert.strictEqual(format(3723), '1h 2m 3s');\nassert.strictEqual(format(3600), '1h');\nassert.strictEqual(format(0), '0s');\nassert.strictEqual(format(-61), '-1m 1s');`)
  },
  {
    name: 'retry with backoff',
    files: lib('retry', 'module.exports = {};\n'),
    request: 'Add retry(fn, { attempts, delayMs }): call the async fn until it succeeds, at most attempts times, doubling the delay each time, then reject with the last error. Do not wait after the last failure.',
    test: test(`${use('retry', 'retry')}\n(async () => { let n = 0; assert.strictEqual(await retry(async () => { if (++n < 3) throw new Error('no'); return 7; }, { attempts: 5, delayMs: 5 }), 7); let m = 0; const t = Date.now(); await assert.rejects(retry(async () => { throw new Error('e' + ++m); }, { attempts: 2, delayMs: 200 }), /e2/); assert.ok(Date.now() - t < 380); })().catch(e => { console.error(e); process.exit(1); });`)
  },
  {
    name: 'semver compare',
    files: lib('semver', "function compare(a, b) {\n  return a.localeCompare(b);\n}\nmodule.exports = { compare };\n"),
    request: 'compare() sorts 1.10.0 before 1.9.0. Compare semantic versions correctly, including that a pre-release such as 1.0.0-rc.1 comes before 1.0.0. Return -1, 0 or 1.',
    test: test(`${use('semver', 'compare')}\nassert.strictEqual(compare('1.10.0','1.9.0'), 1);\nassert.strictEqual(compare('1.0.0-rc.1','1.0.0'), -1);\nassert.strictEqual(compare('1.0.0-rc.2','1.0.0-rc.10'), -1);\nassert.strictEqual(compare('2.0.0','2.0.0'), 0);\nassert.strictEqual(compare('1.0.0-alpha','1.0.0-alpha.1'), -1);`)
  },
  {
    name: 'merge intervals',
    files: lib('intervals', 'module.exports = {};\n'),
    request: 'Add merge(intervals) for [start, end] pairs: return them sorted with overlapping or touching ones merged, without changing the input.',
    test: test(`${use('intervals', 'merge')}\nconst input = [[5,6],[1,3],[3,4],[2,2]];\nassert.deepStrictEqual(merge(input), [[1,4],[5,6]]);\nassert.deepStrictEqual(input, [[5,6],[1,3],[3,4],[2,2]]);\nassert.deepStrictEqual(merge([[1,10],[2,3]]), [[1,10]]);\nassert.deepStrictEqual(merge([]), []);`)
  },
  {
    name: 'slugify unicode',
    files: lib('slug', "function slug(title) {\n  return title.toLowerCase().replace(/ /g, '-');\n}\nmodule.exports = { slug };\n"),
    request: "slug() keeps punctuation and accents. Strip accents (é becomes e), turn every run of other non-alphanumerics into one hyphen, and trim hyphens.",
    test: test(`${use('slug', 'slug')}\nassert.strictEqual(slug('  Crème Brûlée!! '), 'creme-brulee');\nassert.strictEqual(slug('A -- B_c'), 'a-b-c');\nassert.strictEqual(slug('!!!'), '');`)
  },
  {
    name: 'state machine',
    files: lib('order', "const order = () => ({ state: 'new' });\nmodule.exports = { order };\n"),
    request: "Add advance(order, event) with transitions new->paid (pay), paid->shipped (ship), and new or paid -> cancelled (cancel). Return a new object; throw on anything else.",
    test: test(`${use('order', 'order, advance')}\nconst o = order(); const p = advance(o, 'pay');\nassert.strictEqual(o.state, 'new');\nassert.strictEqual(advance(p, 'ship').state, 'shipped');\nassert.strictEqual(advance(p, 'cancel').state, 'cancelled');\nassert.throws(() => advance(o, 'ship'));\nassert.throws(() => advance(o, 'constructor'));`)
  },
  {
    name: 'query string',
    files: lib('query', 'module.exports = {};\n'),
    request: "Add parse(query) turning 'a=1&b=x%20y&a=2' into { a: ['1','2'], b: 'x y' }. Accept a leading '?', treat '+' as a space, and do not let keys like __proto__ change object prototypes.",
    test: test(`${use('query', 'parse')}\nconst r = parse('?a=1&b=x%20y&a=2&c=p+q&d');\nassert.deepStrictEqual(r.a, ['1','2']); assert.strictEqual(r.b, 'x y'); assert.strictEqual(r.c, 'p q'); assert.strictEqual(r.d, '');\nconst s = parse('__proto__=1');\nassert.strictEqual(Object.getPrototypeOf({}).polluted, undefined);\nassert.ok(Object.getPrototypeOf(s) === Object.prototype || Object.getPrototypeOf(s) === null);`)
  },
  {
    name: 'topological sort',
    files: lib('deps', 'module.exports = {};\n'),
    request: 'Add order(graph), where graph maps a name to the names it depends on. Return every name after its dependencies, including names that only appear as dependencies, and throw an Error naming a cycle.',
    test: test(`${use('deps', 'order')}\nconst o = order({ app: ['db','log'], db: ['log'] });\nassert.deepStrictEqual(o, ['log','db','app']);\nassert.throws(() => order({ a: ['b'], b: ['a'] }), /a|b/);\nassert.deepStrictEqual(order({}), []);`)
  }
];
