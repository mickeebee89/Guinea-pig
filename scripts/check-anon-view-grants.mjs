/**
 * check-anon-view-grants — can the PUBLIC WEBSITE actually read the views it is
 * granted? Audit item 131.
 *
 *   node scripts/check-anon-view-grants.mjs
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────
 * On 26 Sep 2026 migration 0060 ended with
 *
 *     revoke all on function public.bio_publish_problem(text) from public, anon;
 *
 * and `public_stylists` filters with `public.bio_publish_problem(p.bio) is null`.
 * cavybeauty.com reads that view with the ANON key, so every public read of it
 * died on `permission denied for function bio_publish_problem`. All six
 * treatment landing pages said "No one is offering hair on Cavy yet" while a
 * stylist qualified. It was live for four days.
 *
 * ⚠️ THE TRAP, STATED ONCE. These views are `security_invoker = false`, so they
 * read their TABLES as the view owner and anon needs no privileges on
 * `providers` or `users`. That is true, and it is ONLY about tables. EXECUTE on
 * a function called in the view body is still checked against the CALLER. A
 * view can be readable and unusable at the same time, and nothing about the
 * view — not its grants, not its definition — says so.
 *
 * Nothing else catches it. `npm run verify` exits 0 while printing the error;
 * safeList() in site/lib/stylists.ts turns it into an empty list and a 200; the
 * typed clients never see it, because the call is inside SQL.
 *
 * ── WHAT IT ASKS ────────────────────────────────────────────────────────
 * For every view in supabase/*.sql granted SELECT to anon: does each
 * `public.<fn>(` in its body still end up executable by anon, reading the
 * migrations in order?
 *
 * ⚠️ OVERLOADS ARE TRACKED BY SIGNATURE, NOT BY NAME, SINCE 0122.
 * This keyed `anonCanExecute` on the bare function name until 28 Nov 2026, so
 * two functions sharing a name collapsed into one answer. 0122 made that live:
 * it revoked `bio_is_publishable(text)` from anon — it is a banned-word oracle
 * when the caller supplies the text — and granted `bio_is_publishable(uuid)`,
 * which reads a shop's STORED bio, then repointed `public_stylists` at it. The
 * name-keyed map saw a revoke, no grant back, and reported the public site as
 * broken while it was in fact working. Verified against the live database as
 * anon the same day: the view returned all nine stylists.
 *
 * ⚠️ AND A MIXED OVERLOAD NOW FAILS RATHER THAN GUESSING. A view body gives
 * arguments as expressions — `p.id`, `p.bio` — not as types, so when a name
 * has several overloads this file CANNOT know which one a view calls. Passing
 * if ANY overload is executable would be the dangerous reading: it would let a
 * granted-but-unused overload certify a revoked one, which is item 131 with a
 * green tick on it. So where the overloads disagree, the view must say which
 * it means:
 *
 *     -- ANON-CALLS: public.bio_is_publishable(uuid) via p.id
 *
 * placed anywhere in the view's file. No annotation and disagreeing overloads
 * is a FAILURE, deliberately — the one thing this check must never do is go
 * quiet on a question it cannot answer.
 *
 * ⚠️ `via <expression>` IS NOT DECORATION, AND IT IS THE HALF THAT MAKES THE
 * ANNOTATION WORTH ANYTHING. An annotation on its own is a claim about the
 * body sitting next to the body, and the two drift: change the call back to
 * `bio_is_publishable(p.bio)` and the stale `(uuid)` line would certify it.
 * So the expression is checked too — the view must actually contain
 * `public.<fn>(<expression>)`. Editing the call without editing the line is
 * then a failure rather than a false pass.
 *
 * ⚠️ WHAT A PASS DOES NOT MEAN. This reads the REPO, not the database — the
 * same honest limit check-handrun-drift.mjs and check-types-freshness.mjs both
 * state about themselves. A grant made by hand in the SQL editor is invisible
 * here, and so is one revoked by hand. It models Postgres's default of EXECUTE
 * to PUBLIC on a newly created function, then applies each grant/revoke it can
 * see, in migration order. The real check is `has_function_privilege('anon',
 * ...)`, which needs a connection CI has not got (item 38).
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SQL_DIR = join(ROOT, 'supabase')
const MIG_DIR = join(SQL_DIR, 'migrations')
const IGNORE = /snapshot/i

/**
 * Comments are stripped before anything is matched.
 *
 * Not fussiness: `public-web-views.sql` has a comment reading "Plain EXISTS
 * rather than has_open_availability()", and a first pass of this analysis by
 * hand reported that function as a second instance of the bug. It is not called
 * anywhere. A commented-out name looks exactly like a called one to a regex.
 */
const stripComments = sql =>
  sql.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ')

const roles = list => list.toLowerCase().split(',').map(r => r.trim().replace(/;$/, ''))
/** `public` is a role that contains everyone, anon included. */
const touchesAnon = list => roles(list).some(r => r === 'anon' || r === 'public')

// ── what each function's EXECUTE looks like after the migrations ───────────
//    true = anon can call it, false = a revoke took it away and nothing
//    gave it back. Absent = no migration creates it.
// Keyed `name(normalised arg types)`, so overloads are separate entries.
const anonCanExecute = new Map()

/**
 * The argument TYPES of a declaration, normalised, so that
 *   (p_lat double precision default null::double precision)
 * and
 *   (double precision)
 * are the same key. Parameter names and DEFAULT clauses are dropped; what is
 * left is compared as a comma-joined lowercase string.
 *
 * A leading token is a parameter NAME only if it is not itself the start of a
 * type. `double precision` and `time without time zone` are multi-word types
 * with no name; `p_bio text` is a name and a type. Getting that wrong produces
 * a key that matches nothing, which surfaces as a loud "no migration creates
 * it" failure rather than a quiet pass — the safe direction.
 */
const TYPE_WORDS = new Set([
  'uuid', 'text', 'boolean', 'bool', 'integer', 'int', 'int2', 'int4', 'int8',
  'smallint', 'bigint', 'numeric', 'decimal', 'real', 'double', 'float',
  'jsonb', 'json', 'date', 'timestamp', 'timestamptz', 'time', 'timetz',
  'interval', 'bytea', 'char', 'character', 'varchar', 'inet', 'citext',
  'record', 'void', 'anyelement', 'money', 'xml',
])

const splitTopLevel = argText => {
  const out = []
  let depth = 0, cur = ''
  for (const ch of argText) {
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  if (cur.trim() !== '') out.push(cur)
  return out
}

const normaliseArgs = argText => {
  if (argText.trim() === '') return ''
  return splitTopLevel(argText).map(a => {
    let t = a.replace(/\s+/g, ' ').trim().toLowerCase()
    t = t.replace(/\s+default\s+[\s\S]*$/, '')          // drop DEFAULT …
    t = t.replace(/^(?:in|out|inout|variadic)\s+/, '')    // drop the mode
    const words = t.split(' ')
    if (words.length > 1 && !TYPE_WORDS.has(words[0].replace(/\[\]$/, ''))) {
      words.shift()                                       // the first word was a name
    }
    return words.join(' ').trim()
  }).join(',')
}

/** The text between the parens that open after `position`, balanced. */
const argsAt = (src, position) => {
  let depth = 0, start = -1
  for (let i = position; i < src.length; i++) {
    if (src[i] === '(') { if (depth === 0) start = i + 1; depth++ }
    else if (src[i] === ')') { depth--; if (depth === 0) return src.slice(start, i) }
  }
  return null
}

for (const f of readdirSync(MIG_DIR).filter(f => f.endsWith('.sql')).sort()) {
  const src = stripComments(readFileSync(join(MIG_DIR, f), 'utf8'))

  // Postgres grants EXECUTE to PUBLIC on a new function unless told otherwise,
  // so creation starts a function as reachable and a later revoke is what
  // changes that. Modelling it the other way round would flag every function
  // nobody has ever granted explicitly, which is most of them.
  for (const m of src.matchAll(
    /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-z0-9_]+)\s*\(/gi)) {
    const args = argsAt(src, m.index + m[0].length - 1)
    if (args === null) continue
    const key = `${m[1].toLowerCase()}(${normaliseArgs(args)})`
    if (!anonCanExecute.has(key)) anonCanExecute.set(key, true)
  }

  // Order within a file matters as much as order between files: 0064 revokes
  // from public and then grants to anon, two lines apart, and reading them in
  // the wrong order inverts the answer.
  for (const m of src.matchAll(
    /(revoke|grant)\s+(?:all|execute)[^;]*?\s+on\s+function\s+(?:public\.)?([a-z0-9_]+)\s*\(/gi)) {
    const open = m.index + m[0].length - 1
    const args = argsAt(src, open)
    if (args === null) continue
    const close = src.indexOf(')', open + args.length)
    const tail = src.slice(close + 1, src.indexOf(';', close) + 1)
    const list = /\s+(?:from|to)\s+([^;]+);/i.exec(tail)
    if (!list || !touchesAnon(list[1])) continue
    const key = `${m[2].toLowerCase()}(${normaliseArgs(args)})`
    anonCanExecute.set(key, m[1].toLowerCase() === 'grant')
  }
}

/** Every signature this repo knows for a bare function name. */
const signaturesOf = name => [...anonCanExecute.keys()]
  .filter(k => k.slice(0, k.indexOf('(')) === name)

// ── every view the anon key is allowed to select ───────────────────────────
let checked = 0
const problems = []

for (const f of readdirSync(SQL_DIR).filter(f => f.endsWith('.sql') && !IGNORE.test(f))) {
  const raw = readFileSync(join(SQL_DIR, f), 'utf8')
  const src = stripComments(raw)

  const granted = new Set()
  for (const m of src.matchAll(
    /grant\s+select\s+on\s+(?:table\s+)?(?:public\.)?([a-z0-9_]+)\s+to\s+([^;]+);/gi)) {
    if (touchesAnon(m[2])) granted.add(m[1].toLowerCase())
  }
  if (granted.size === 0) continue

  for (const m of src.matchAll(
    /create\s+(?:or\s+replace\s+)?view\s+(?:public\.)?([a-z0-9_]+)([\s\S]*?);/gi)) {
    const view = m[1].toLowerCase()
    if (!granted.has(view)) continue
    checked++

    for (const call of new Set(
      [...m[2].matchAll(/public\.([a-z0-9_]+)\s*\(/gi)].map(c => c[1].toLowerCase()))) {
      const sigs = signaturesOf(call)

      if (sigs.length === 0) {
        problems.push({
          file: basename(f), view, fn: call,
          why: 'no migration creates it, so its grants cannot be read here',
        })
        continue
      }

      const states = sigs.map(k => anonCanExecute.get(k))

      // All overloads agree. The common case, and the answer is theirs.
      if (states.every(v => v === true)) continue
      if (states.every(v => v === false)) {
        problems.push({
          file: basename(f), view, fn: call,
          why: 'a migration revoked EXECUTE from anon (or from public) and nothing granted it back',
        })
        continue
      }

      // They disagree, so which one this view calls decides it — and a view
      // body names arguments, not types. The file has to say.
      const declared = [...raw.matchAll(
        /--\s*ANON-CALLS:\s*(?:public\.)?([a-z0-9_]+)\s*\(([^)]*)\)\s+via\s+([^\s]+)/gi)]
        .map(d => ({
          key: `${d[1].toLowerCase()}(${normaliseArgs(d[2])})`,
          fn: d[1].toLowerCase(),
          via: d[3].trim().toLowerCase().replace(/[.,;]$/, ''),
        }))
      const decl = declared.find(d => d.fn === call)
      const picked = decl?.key

      // The annotation has to describe THIS body, or it is just a comment that
      // used to be true. `m[2]` is the view's own text.
      if (decl) {
        const bodyCalls = [...stripComments(m[2]).matchAll(
          new RegExp(`public\\.${call}\\s*\\(\\s*([^),]+)`, 'gi'))]
          .map(c => c[1].trim().toLowerCase())
        if (!bodyCalls.includes(decl.via)) {
          problems.push({
            file: basename(f), view, fn: call,
            why: `the file declares ANON-CALLS ${picked} via ${decl.via}, but the view calls it `
               + `with ${bodyCalls.length ? bodyCalls.join(' / ') : 'nothing this check could read'}. `
               + `The annotation and the body disagree, so one of them is wrong — and the body is `
               + `what runs.`,
          })
          continue
        }
      }

      if (!picked) {
        problems.push({
          file: basename(f), view, fn: call,
          why: `it has ${sigs.length} overloads and they do not agree — `
             + `${sigs.filter(k => anonCanExecute.get(k)).join(', ') || 'none'} reachable by anon, `
             + `${sigs.filter(k => !anonCanExecute.get(k)).join(', ')} not. `
             + `A view body names arguments, not types, so this file cannot tell which one you mean. `
             + `Add a line saying so: -- ANON-CALLS: public.${call}(<type>)`,
        })
        continue
      }

      if (anonCanExecute.get(picked) === true) continue
      problems.push({
        file: basename(f), view, fn: call,
        why: `the file declares ANON-CALLS ${picked}, and a migration revoked EXECUTE on `
           + `that signature from anon (or from public) without granting it back`,
      })
    }
  }
}

if (problems.length > 0) {
  for (const p of problems) {
    console.error(
      `${p.file}: view ${p.view} is granted to anon and calls public.${p.fn}(), but ${p.why}.\n` +
      `  The public website reads this view with the anon key, so EVERY read of it fails with\n` +
      `  "permission denied for function ${p.fn}" — not fewer rows, no rows and an error.\n` +
      `  Fix by granting a BOOLEAN wrapper rather than the function itself where the return\n` +
      `  value would tell the public something (0064 does this), or grant EXECUTE to anon.`,
    )
  }
  console.error(
    `\nanon view grants — ${problems.length} view/function pair(s) the public site cannot read.\n` +
    `This is exactly item 131, which was live for four days while every check passed.`,
  )
  process.exit(1)
}

console.log(
  `anon view grants — ${checked} anon-readable view(s) checked; every public.<fn>() they call ` +
  `is still executable by anon (read from the repo, not the database)`,
)
