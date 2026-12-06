/**
 * Corrections issues de la revue indépendante : un test par correction (numéros = ceux de la revue).
 * Décor partagé : pilote-world.ts.
 */
import { expect } from 'claude-code/testing'

import type { Pilote, TurnRow } from '../types'
import { confirmQuestion, shownCommand } from './qualite'
import { invalidateProof, isLintCommand, isProofCommand, isTestCommand, quotePlan, withProof } from './pilote-checks'
import { PILOTE_OFF, classify } from './pilote-lib'
import { DEPLOY, DIGEST, REGISTRE, SHA, bash, cmd, entriesOf, green, launch, piloteCall, report, start, toProd, until, world } from './pilote-world'
import { chain, findDigest, inferEnvironment, redact, sha256 } from './registre'
import { registreWriteDenial } from './registre-garde'
import { isMarkedInterrupted, isOrphanTurn, sameModel } from './reliability'
import { test } from './test-kit'

const on1 = (over: Partial<Pilote> = {}): Pilote => ({ ...PILOTE_OFF, isOn: true, ...over })
const CONFIRM = { options: { confirmBeforeProd: true } }

// ---- 1. preuve de test/lint : environnement, cd, options neutralisantes ----------------------------------

test('1 · variables d’environnement : liste blanche seulement (PATH, NODE_OPTIONS, LD_*, DYLD_* refusés)', () => {
  expect(isTestCommand('CI=1 NODE_ENV=test npm test')).toBe(true)
  expect(isTestCommand('FORCE_COLOR=0 TZ=UTC RUST_BACKTRACE=1 cargo test')).toBe(true)
  for (const bad of ['PATH=/tmp/x:$PATH npm test', 'PATH=/tmp npm test', 'NODE_OPTIONS=--require=./x.js npm test', 'LD_PRELOAD=/x.so pytest', 'DYLD_INSERT_LIBRARIES=/x npm test', 'CI=1 PATH=/tmp npm test']) {
    expect(isTestCommand(bad)).toBe(false)
  }
  expect(isLintCommand('NODE_OPTIONS=--x npm run lint')).toBe(false)
})

test('1 · cd : seulement vers l’intérieur de la racine du projet', () => {
  expect(isTestCommand('cd packages/a && npm test', '/repo')).toBe(true)
  expect(isTestCommand('cd /repo/app && npm test', '/repo')).toBe(true)
  expect(isTestCommand('cd ./app/../lib && npm test', '/repo')).toBe(true)
  for (const bad of ['cd /tmp && npm test', 'cd .. && npm test', 'cd ../x && npm test', 'cd app/../.. && npm test', 'cd ~ && npm test', 'cd - && npm test', 'cd $HOME && npm test', 'cd /repo/../etc && npm test', 'cd /repository && npm test']) {
    expect(isTestCommand(bad, '/repo')).toBe(false)
  }
  expect(isTestCommand('cd /repo/app && npm test', '')).toBe(false) // racine inconnue : pas de chemin absolu
})

test('1 · options qui neutralisent : --passWithNoTests, --version, --help, -h, --collect-only, --co, --no-run, --listTests, --exit-zero', () => {
  const tests = ['npm test -- --passWithNoTests', 'vitest run --passWithNoTests', 'jest --version', 'pytest --help', 'pytest -h', 'pytest --collect-only', 'pytest --co', 'cargo test --no-run', 'jest --listTests']
  for (const c of tests) expect(isTestCommand(c)).toBe(false)
  for (const c of ['eslint . --exit-zero', 'eslint --version', 'ruff check --help', 'biome check -h']) expect(isLintCommand(c)).toBe(false)
  expect(isTestCommand('npx vitest run')).toBe(true)
  expect(isLintCommand('eslint .')).toBe(true)
})

// ---- 2. preuve de déploiement ------------------------------------------------------------------

test('2 · le DERNIER déploiement réussi remplace le précédent ; dry-run, help, version et migrations ne comptent pas', () => {
  const prod = on1({ step: 'prod', isProdAllowed: true })
  const first = withProof(prod, 'vercel --prod', true, { output: `a sha256:${'1'.repeat(64)}`, head: 'h1' })
  const second = withProof(first, 'vercel --prod --force', true, { output: `b sha256:${'2'.repeat(64)}`, head: 'h2' })
  expect(second.proof).toMatchObject({ deploy: true, deployCommand: 'vercel --prod --force', deployDigest: `sha256:${'2'.repeat(64)}`, deployHead: 'h2' })
  for (const c of ['vercel --prod --dry-run', 'vercel --prod --help', 'vercel --prod --version', 'npx prisma migrate deploy', 'npm run db:migrate', 'alembic upgrade head', 'python manage.py migrate', 'deploy --prod migrate up']) {
    expect(isProofCommand(c)).toBe(false)
    expect(withProof(first, c, true)).toBe(first)
  }
  // Elles restent des commandes de déploiement (donc soumises à la garde du pilote).
  expect(classify('npx prisma migrate deploy')).toBe('deploy')
  expect(classify('vercel --prod --dry-run')).toBe('deploy')
})

test('2 · l’environnement n’a pas à être la production : « npm run deploy » (unknown) est une preuve valable', async ($, on) => {
  const w = world(on)
  await start($)
  await toProd($, w)
  expect((await $.tool.call(bash('npm run deploy'))).deny).toBeUndefined()
  expect(String((await report($, 'prod')).result)).toContain('Pilote terminé')
  expect(entriesOf(w.files).find(e => e.type === 'released')).toMatchObject({ command: 'npm run deploy', environment: 'unknown' })
})

test('2 · released.command est le dernier déploiement réussi, pas le premier', async ($, on) => {
  const w = world(on)
  await start($)
  await toProd($, w)
  await $.tool.call(bash(DEPLOY))
  await $.tool.call(bash(`${DEPLOY} --force`))
  await $.tool.call(bash(`${DEPLOY} --dry-run`))
  await report($, 'prod')
  expect(entriesOf(w.files).find(e => e.type === 'released')?.command).toBe(`${DEPLOY} --force`)
})

// ---- 3. secrets ------------------------------------------------------------------------------

test('3 · redact : jetons, mots de passe, VAR=valeur, Bearer, Authorization, URL à identifiants', () => {
  expect(redact('deploy --token=abc123 --password hunter2')).toBe('deploy --token=*** --password ***')
  expect(redact('mysql -u root -p secret db')).toBe('mysql -u root -p *** db')
  expect(redact('psql -h h -p s3 mydb')).toContain('-p ***')
  expect(redact('API_KEY=xyz CI=1 npm run deploy')).toBe('API_KEY=*** CI=*** npm run deploy')
  expect(redact('curl -H "Authorization: Bearer abc.def" https://x')).toBe('curl -H "Authorization: ***" https://x')
  expect(redact('curl -H "X: Bearer abc.def"')).toBe('curl -H "X: Bearer ***"')
  expect(redact('git clone https://user:pa55@github.com/o/r.git')).toBe('git clone https://***@github.com/o/r.git')
  expect(redact('npm test')).toBe('npm test')
})

test('3 · le plan et les motifs sont masqués dans le registre ; failed_pause ne garde que test, lint, deploy et git', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($, 'Plan : déployer avec --token=SECRET1 et DB_URL=postgres://u:pw@h/db')
  const approved = entriesOf(w.files)[0]!
  expect(String(approved.plan)).not.toContain('SECRET1')
  expect(String(approved.plan)).not.toContain('pw@')
  expect(String(approved.plan)).toContain('--token=***')
  await $.tool.call(bash('ls -la'))
  await $.tool.call(bash('echo MON_SECRET=abc'))
  await $.tool.call(bash('npm test'))
  await $.tool.call(bash('git status'))
  await report($, 'tests', 'echec', 'échec avec --password=hunter2')
  await report($, 'tests', 'echec', 'B')
  await report($, 'tests', 'echec', 'C')
  const pause = entriesOf(w.files).find(e => e.type === 'failed_pause')!
  expect(pause.commands).toEqual(['npm test [ok]', 'git status [ok]'])
  expect(JSON.stringify(pause.reasons)).not.toContain('hunter2')
  expect(JSON.stringify(pause.reasons)).toContain('--password=***')
})

// ---- 5. garde du registre ----------------------------------------------------------------------

test('5 · registreWriteDenial : écritures refusées, lectures permises', () => {
  for (const tool of ['Write', 'Edit', 'NotebookEdit']) {
    expect(registreWriteDenial(tool, { file_path: '/repo/.orchestre/releases.jsonl' })).toBeDefined()
    expect(registreWriteDenial(tool, { notebook_path: '.orchestre/x.ipynb' })).toBeDefined()
    expect(registreWriteDenial(tool, { file_path: '/repo/src/a.ts' })).toBeUndefined()
  }
  const writes = ['echo x >> .orchestre/releases.jsonl', 'echo x > .orchestre/releases.jsonl', 'tee .orchestre/releases.jsonl', 'sed -i s/a/b/ .orchestre/releases.jsonl', 'rm .orchestre/releases.jsonl', 'mv .orchestre/releases.jsonl /tmp/x', 'cp /tmp/x .orchestre/releases.jsonl', 'truncate -s 0 .orchestre/releases.jsonl', 'node -e "fs.writeFileSync(\'.orchestre/releases.jsonl\',\'\')"', 'python -c "open(\'.orchestre/releases.jsonl\',\'w\')"', 'python3 -c "x" .orchestre/releases.lock']
  for (const c of writes) expect(registreWriteDenial('Bash', { command: c })).toBeDefined()
  const reads = ['cat .orchestre/releases.jsonl', 'tail -n 3 .orchestre/releases.jsonl', 'grep released .orchestre/releases.jsonl 2>&1', 'wc -l .orchestre/releases.jsonl >/dev/null', 'echo hi > out.txt']
  for (const c of reads) expect(registreWriteDenial('Bash', { command: c })).toBeUndefined()
  expect(registreWriteDenial('Read', { file_path: '.orchestre/releases.jsonl' })).toBeUndefined()
})

test('5 · pilote actif : Write et Bash d’écriture refusés, lecture permise ; pilote éteint : rien n’est refusé', async ($, on) => {
  world(on)
  await start($)
  const write = { tool: 'Write', file_path: '/repo/.orchestre/releases.jsonl', content: 'x' } as never
  expect((await $.tool.call(write)).deny).toBeUndefined() // pilote éteint
  await $.command.run(cmd('pilote'))
  expect((await $.tool.call(write)).deny).toContain('registre')
  expect((await $.tool.call(bash('echo x >> .orchestre/releases.jsonl'))).deny).toContain('registre')
  expect((await $.tool.call(bash('cat .orchestre/releases.jsonl'))).deny).toBeUndefined()
  expect((await $.tool.call({ tool: 'Edit', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' } as never)).deny).toBeUndefined()
})

// ---- 7. chaîne corrompue : on n'ajoute rien --------------------------------------------------------

test('7 · chaîne corrompue : rien n’est ajouté, toast avec la ligne en défaut, le pilote continue', async ($, on) => {
  const good = await chain({ type: 'approved', ts: '2026-12-01T00:00:00.000Z', plan: 'ancien' }, '')
  const tampered = good.line.replace('ancien', 'falsifié')
  const w = world(on, { files: { [REGISTRE]: `${tampered}\n` } })
  await start($)
  const ran = await launch($)
  expect(String(ran.result)).toContain('Lancement validé')
  expect(w.files.get(REGISTRE)).toBe(`${tampered}\n`)
  expect(w.toasts.some(t => t.includes('corrompu') && t.includes('ligne 1') && t.includes('NON ajoutée'))).toBe(true)
  await $.tool.call(bash('npm test'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')
})

// ---- 8. released en attente --------------------------------------------------------------------

test('8 · écriture de released ratée : entrée gardée, réessayée au tick suivant, note demandée seulement ensuite', async ($, on) => {
  const w = world(on)
  await start($)
  await toProd($, w)
  await $.tool.call(bash(DEPLOY))
  w.state.failWrite = true
  expect(String((await report($, 'prod')).result)).toContain('Pilote terminé')
  await w.clock.advance(1000)
  expect(w.asked.some(a => a.header === 'Note')).toBe(false) // pas de note sans livraison écrite
  expect(entriesOf(w.files).map(e => e.type)).toEqual(['approved'])
  const failToasts = w.toasts.filter(t => t.includes('écriture impossible')).length
  expect(failToasts).toBeGreaterThanOrEqual(1)
  await w.clock.advance(2500) // tick : l'écriture échoue encore, sans nouveau toast
  expect(w.toasts.filter(t => t.includes('écriture impossible')).length).toBe(failToasts)
  w.state.failWrite = false
  await until(w.clock, () => entriesOf(w.files).length >= 3) // tick : réussite, puis note
  const types = entriesOf(w.files).map(e => e.type)
  expect(types).toEqual(['approved', 'released', 'evaluation'])
  expect(entriesOf(w.files)[2]?.releasedHash).toBe(entriesOf(w.files)[1]?.hash)
  expect(w.asked.filter(a => a.header === 'Note')).toHaveLength(1)
})

// ---- 9. tours de sa propre session au rechargement ----------------------------------------------------

const turn = (over: Partial<TurnRow>): TurnRow => ({ id: 'turn:t', title: 't', sub: 'conversation', status: 'running', start: 1_990_000, session: 'abcdef12', ...over })

test('9 · currentTurnId vide (rechargement) : un tour récent de la session n’est pas orphelin ; un tour très ancien l’est', () => {
  const at = 10 * 3_600_000
  expect(isOrphanTurn(turn({ start: at - 60_000 }), 'abcdef12', '', at)).toBe(false)
  expect(isOrphanTurn(turn({ start: at - 7 * 3_600_000 }), 'abcdef12', '', at)).toBe(true)
  expect(isOrphanTurn(turn({ id: 'turn:x', start: at - 60_000 }), 'abcdef12', 'c', at)).toBe(true) // tour courant connu : l'ancien comportement
  expect(isMarkedInterrupted(turn({ status: 'failed', action: 'interrompu' }))).toBe(true)
  expect(isMarkedInterrupted(turn({ status: 'failed', action: 'Bash' }))).toBe(false)
})

test('9 · au démarrage le tour courant n’est pas fermé, et finishTurn rouvre un tour marqué « interrompu » à tort', async ($, on) => {
  const rows = [turn({ id: 'turn:t1' }), turn({ id: 'turn:t2', status: 'failed', action: 'interrompu', end: 1_995_000 })]
  const w = world(on, { store: { turns: rows } })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await start($)
  const stored = async () => w.data.turns as TurnRow[]
  expect((await stored()).find(r => r.id === 'turn:t1')?.status).toBe('running')
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await $.turn.complete({ answer: 'ok', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' })
  const after = await stored()
  expect(after.find(r => r.id === 'turn:t1')?.status).toBe('done')
  const reopened = after.find(r => r.id === 'turn:t2')
  expect(reopened?.status).toBe('done')
  expect(reopened?.action).toBeUndefined()
})

// ---- 10. sameModel ---------------------------------------------------------------------------------

test('10 · sameModel : un modèle vide ne ressemble à aucun autre', () => {
  expect(sameModel('', 'claude-opus-5-5')).toBe(false)
  expect(sameModel('opus', '')).toBe(false)
  expect(sameModel('', '')).toBe(false)
  expect(sameModel(' opus ', 'claude-opus-5-5')).toBe(true)
})

// ---- 11. invalidation des preuves -------------------------------------------------------------------

test('11 · un Edit, Write ou NotebookEdit réussi pendant l’étape tests invalide les preuves déjà retenues', async ($, on) => {
  world(on)
  await start($)
  await launch($)
  await $.tool.call(bash('npm test'))
  await $.tool.call({ tool: 'Edit', file_path: '/repo/src/a.ts', old_string: 'a', new_string: 'b' } as never)
  expect(String((await report($, 'tests')).result)).toContain('refusé')
  await $.tool.call(bash('npm test'))
  await $.tool.call({ tool: 'Write', file_path: '/repo/src/b.ts', content: 'x' } as never)
  expect(String((await report($, 'tests')).result)).toContain('refusé')
  await $.tool.call(bash('npm test'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')
})

test('11 · invalidateProof : seulement à l’étape tests, et les autres preuves restent', () => {
  const p = on1({ step: 'tests', proof: { tests: true, lint: true } })
  expect(invalidateProof(p).proof).toEqual({ tests: undefined, lint: undefined })
  const ci = on1({ step: 'ci', proof: { tests: true } })
  expect(invalidateProof(ci)).toBe(ci)
  const none = on1({ step: 'tests' })
  expect(invalidateProof(none)).toBe(none)
})

// ---- 12. lint : monorepos et clippy --------------------------------------------------------------------

test('12 · lint reconnu : pnpm -r lint, pnpm --filter x lint, npm run lint --workspaces, turbo run lint, nx lint', () => {
  const yes = ['pnpm -r lint', 'pnpm --filter web lint', 'pnpm --filter=web run lint', 'npm run lint --workspaces', 'npm run lint -ws', 'yarn workspace app lint', 'turbo run lint', 'npx turbo run lint', 'nx lint', 'nx run-many --target=lint', 'nx run-many -t lint', 'cd app && pnpm -r lint']
  for (const c of yes) expect(isLintCommand(c)).toBe(true)
  for (const c of ['pnpm -r build', 'turbo run build', 'nx build', 'pnpm -r lint | tail', 'turbo run lint; true']) expect(isLintCommand(c)).toBe(false)
})

test('12 · clippy n’est exigé que s’il est installé (cargo clippy --version réussit)', async ($, on) => {
  const files = { '/repo/Cargo.toml': '[package]' }
  const w = world(on, { files, failing: ['cargo'] })
  await start($)
  await launch($)
  await $.tool.call(bash('cargo test'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante') // clippy absent : le test suffit
  expect(w.calls.some(c => c[0] === 'cargo' && c.includes('--version'))).toBe(true)
})

test('12 · clippy installé : exigé avec les tests', async ($, on) => {
  world(on, { files: { '/repo/Cargo.toml': '[package]' } })
  await start($)
  await launch($)
  await $.tool.call(bash('cargo test'))
  expect(String((await report($, 'tests')).result)).toContain('clippy')
  await $.tool.call(bash('cargo test'))
  await $.tool.call(bash('cargo clippy -- -D warnings'))
  expect(String((await report($, 'tests')).result)).toContain('Étape suivante')
})

// ---- 13. troncatures dites ------------------------------------------------------------------------

test('13 · plan tronqué au feu vert : la mention donne le nombre de caractères ; un plan court n’en a pas', () => {
  const long = Array.from({ length: 30 }, (_, i) => `Étape ${i} : ${'x'.repeat(50)}`).join('\n')
  const total = long.split('\n').reduce((n, l) => n + l.length, 0)
  expect(quotePlan(long)).toContain(`> … (tronqué, ${total} caractères au total)`)
  expect(quotePlan('Étape 1\nÉtape 2')).not.toContain('tronqué')
  expect(quotePlan(`une ligne ${'y'.repeat(400)}`)).toContain('tronqué')
})

test('13 · commande de confirmation tronquée : le texte le dit avec la longueur totale', () => {
  const long = `deploy ${'a'.repeat(893)}`
  expect(long).toHaveLength(900)
  expect(shownCommand(long)).toContain('(tronquée, 900 caractères au total)')
  expect(confirmQuestion(long, SHA, undefined, 'diff')).toContain('tronquée, 900')
  expect(shownCommand('vercel --prod')).toBe('vercel --prod')
  expect(confirmQuestion('vercel --prod', SHA, undefined, 'diff')).not.toContain('tronquée')
})

// ---- 14. exemption liée au dialogue précis ---------------------------------------------------------------

test('14 · pendant la confirmation du mod, une autre question du modèle reste refusée', CONFIRM, async ($, on) => {
  let release = () => {}
  const hold = new Promise<void>(r => (release = r))
  const w = world(on, { hold })
  await start($)
  await toProd($, w)
  const pending = $.tool.call(bash(DEPLOY))
  await until(w.clock, () => w.asked.some(a => a.header === 'Prod'))
  expect(w.asked.some(a => a.header === 'Prod')).toBe(true)
  const q = { question: 'Autre chose ?', header: 'H', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false }
  expect((await $.tool.call({ tool: 'AskUserQuestion', questions: [q] } as never)).deny).toContain('pas de question')
  release()
  expect((await pending).deny).toBeUndefined() // la confirmation du mod, elle, est passée
})

// ---- 15. registre : détails --------------------------------------------------------------------------------

test('15 · findDigest : le DERNIER sha256 de la sortie ; inferEnvironment ignore -e X=Y', () => {
  const a = `sha256:${'a'.repeat(64)}`
  const b = `sha256:${'b'.repeat(64)}`
  expect(findDigest(`base ${a}\npushed ${b}`)).toBe(b)
  expect(inferEnvironment('deploy.sh -e KEY=val')).toBe('unknown')
  expect(inferEnvironment('deploy.sh -e staging')).toBe('staging')
  expect(inferEnvironment('deploy.sh --env=prod-eu')).toBe('prod-eu')
  expect(inferEnvironment('vercel --prod -e KEY=val')).toBe('production')
})

test('15 · planHash = hash du texte réellement enregistré ; released.head = HEAD au moment du déploiement', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($, 'Plan avec --token=SECRET et un texte\u0007de contrôle')
  const approved = entriesOf(w.files)[0]!
  expect(approved.planHash).toBe(await sha256(String(approved.plan)))
  await $.tool.call(bash('npm test'))
  await report($, 'tests')
  w.g.runs = green(SHA)
  await report($, 'ci')
  w.outputs.set(DEPLOY, `old ${DIGEST}`)
  await $.tool.call(bash(DEPLOY))
  w.g.head = 'fedcba9876543210fedcba9876543210fedcba98' // un commit arrive après le déploiement
  await report($, 'prod')
  const released = entriesOf(w.files).find(e => e.type === 'released')!
  expect(released.head).toBe(SHA)
  expect(released.artifactDigest).toBe(DIGEST)
})

test('feu vert : la question montre bien un rapport non tronqué pour un plan court (non-régression)', async ($, on) => {
  const w = world(on)
  await start($)
  await launch($, 'Plan court')
  expect(w.asked[0]?.question).toContain('> Plan court')
  expect(w.asked[0]?.question).not.toContain('tronqué')
  expect(piloteCall({})).toBeDefined()
})
