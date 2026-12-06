import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseWorktrees, parseStatus, inside, projectKey, checkoutFor, spacesFor, removalBlock, resumeCommand, resumablePanes, spaceAside } from '../mods/project-spaces/data.js';

test('NUL worktree records preserve unusual paths, detached, locked, prunable and bare entries', () => {
  const rows = parseWorktrees('worktree C:/项目/repo\0HEAD abc\0branch refs/heads/main\0\0worktree C:/tree with\nnewline\0HEAD def\0detached\0locked reason\0\0worktree C:/missing\0prunable missing gitdir\0\0worktree C:/bare\0bare\0\0');
  assert.equal(rows.length, 4);
  assert.equal(rows[0].branch, 'main'); assert.equal(rows[0].main, true);
  assert.equal(rows[1].path, 'C:/tree with\nnewline'); assert.equal(rows[1].main, false);
  assert.equal(rows[1].branch, null); assert.equal(rows[1].locked, 'reason');
  assert.equal(rows[2].prunable, 'missing gitdir'); assert.equal(rows[3].bare, true);
  assert.deepEqual(parseWorktrees(''), []);
});

test('space aside keeps a named main-checkout space beside its project, like Orca', () => {
  assert.equal(spaceAside({ name: 'Fix login', named: true }, 'Repo'), 'Fix login');
  assert.equal(spaceAside({ name: 'Fix login', named: false }, 'Repo'), null);
  assert.equal(spaceAside({ name: 'Repo', named: true }, 'Repo'), null);
  assert.equal(spaceAside({ name: 'Repo task', named: true }, 'Repo'), null);
  assert.equal(spaceAside({ name: 'Fix login', named: true }, null), null);
  assert.equal(spaceAside(null, 'Repo'), null);
});

test('status tracks changes and upstream without implying deletion safety', () => {
  assert.deepEqual(parseStatus('# branch.head topic\n# branch.upstream origin/topic\n# branch.ab +2 -3\n'), { dirty:false, upstream:'origin/topic', ahead:2, behind:3 });
  assert.equal(parseStatus('? untracked\n').dirty, true);
  assert.equal(parseStatus('1 .M N... 100644 100644 100644 abc abc file\n').dirty, true);
  assert.equal(parseStatus('u UU N... conflict\n').dirty, true);
  assert.equal(parseStatus('# branch.head (detached)\n').upstream, null);
});

test('Windows paths deduplicate, Unix paths stay case-sensitive and machines remain distinct', () => {
  assert.equal(projectKey(null, 'C:\\Repo\\.git\\'), projectKey(null, 'c:/repo/.git'));
  assert.notEqual(projectKey('remote', '/repo/.git'), projectKey(null, '/repo/.git'));
  assert.equal(inside('C:\\repo\\src', 'c:/Repo'), true);
  assert.equal(inside('/repo-other', '/repo'), false);
  assert.equal(inside('/Repo/src', '/repo'), false);
  assert.equal(inside(null, '/repo'), false);
  assert.notEqual(projectKey(null, '/tmp/tree\\\\name'), projectKey(null, '/tmp/tree/name'));
});

test('deepest checkout owns a space, including nested cwd and machine separation', () => {
  const rows = [{path:'/repo'}, {path:'/repo/trees/topic'}];
  const sp = [
    {id:'main',machine:null,folder:'/repo',tabs:[]},
    {id:'topic',machine:null,folder:'/old',tabs:[{id:'tab'}]},
    {id:'remote',machine:'remote',folder:'/repo/trees/topic',tabs:[]},
  ];
  const ps = [{tab:'tab',cwd:'/repo/trees/topic/src'}];
  assert.equal(checkoutFor('/repo/trees/topic/src',rows), rows[1]);
  assert.deepEqual(spacesFor(rows[1],rows,sp,ps,null).map(s=>s.id), ['topic']);
  assert.deepEqual(spacesFor(rows[0],rows,sp,ps,null).map(s=>s.id), ['main']);
});

test('force deletion permits dirty, locked, detached and missing but protects main, open and unknown checkouts', () => {
  const clean = {path:'/tree',branch:'topic',status:{dirty:false}};
  assert.equal(removalBlock(clean,false), null);
  for (const row of [undefined, {...clean,main:true}, {...clean,bare:true}, {...clean,error:'offline'}, {path:'/tree'}]) {
    assert.ok(removalBlock(row,false));
  }
  for (const row of [{...clean,locked:true}, {...clean,branch:null}, {path:'/missing',prunable:true}, {path:'/missing',locked:true,error:'missing directory'}, {...clean,status:{dirty:true}}]) {
    assert.equal(removalBlock(row,false),null);
    assert.match(removalBlock(row,true),/Close/);
  }
  assert.match(removalBlock(clean,true), /Close/);
});

test('real Git lists unopened worktrees from common dir and reports dirty/untracked state', async t => {
  const root = await mkdtemp(join(tmpdir(), 'herdr-projects-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const git = (cwd,args) => execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true});
  const repo = join(root,'project'), tree = join(root,'tree with spaces');
  git(root,['init',repo]);
  git(repo,['-c','user.name=Test','-c','user.email=test@example.com','commit','--allow-empty','-m','initial']);
  git(repo,['worktree','add','-b','topic',tree]);
  const common = git(tree,['rev-parse','--path-format=absolute','--git-common-dir']).trim();
  const rows = parseWorktrees(git(common,['worktree','list','--porcelain','-z']));
  assert.equal(rows.length,2); assert.equal(rows[1].branch,'topic');
  assert.equal(parseStatus(git(tree,['status','--porcelain=v2','--branch'])).dirty,false);
  const {writeFile} = await import('node:fs/promises');
  await writeFile(join(tree,'untracked.txt'),'keep');
  assert.equal(parseStatus(git(tree,['status','--porcelain=v2','--branch'])).dirty,true);
  assert.throws(()=>git(common,['worktree','remove','--',tree]));
  git(repo,['worktree','lock',tree]);
  git(common,['worktree','remove','--force','--force','--',tree]);
  assert.equal(parseWorktrees(git(common,['worktree','list','--porcelain','-z'])).length,1);
  assert.equal(git(repo,['branch','--list','topic']).trim(),'topic');
  const {access} = await import('node:fs/promises');
  await assert.rejects(access(tree));

  const missing = join(root,'missing');
  git(repo,['worktree','add','--detach',missing]);
  git(repo,['worktree','lock',missing]);
  await rm(missing,{recursive:true,force:true});
  const missingRow = parseWorktrees(git(common,['worktree','list','--porcelain','-z'])).find(row=>!row.main);
  assert.ok(missingRow.locked);
  assert.equal(removalBlock({...missingRow,error:'missing directory'},false),null);
  git(common,['worktree','remove','--force','--force','--',missing]);
  assert.equal(parseWorktrees(git(common,['worktree','list','--porcelain','-z'])).length,1);
});

test('resume registry turns recorded sessions into exact agent commands', () => {
  assert.equal(resumeCommand('pi','C:\\s\\a b.jsonl'),null,'herdr-core resumes Pi itself');
  assert.equal(resumeCommand('claude','abc-123'),'claude --resume abc-123');
  assert.equal(resumeCommand('codex','abc-123'),'codex resume abc-123');
  assert.equal(resumeCommand('copilot','abc-123'),'copilot --resume=abc-123');
  assert.equal(resumeCommand('cursor','abc-123'),'cursor-agent --resume abc-123');
  assert.equal(resumeCommand('opencode','ses_1'),'opencode --session ses_1');
  assert.equal(resumeCommand('agy','b5407f5d-333c'),'agy --conversation b5407f5d-333c');
  assert.equal(resumeCommand('unknown-agent','x'),null);
  assert.equal(resumeCommand('claude',''),null);
});

test('resumable panes are labelled shells, never live agents or mod panes', () => {
  const terminals=[
    {address:'t1',labels:{'resume.app':'agy','resume.session':'conv-1','resume.kind':'id'}},
    {address:'t2',labels:{'resume.app':'claude','resume.session':'id-2','resume.kind':'id'}},
    {address:'t3',labels:{}},
    {address:'t4',labels:{'resume.app':'mystery','resume.session':'x','resume.kind':'id'}},
  ];
  const panes=[
    {pane:'p1',terminal:'t1',tab:'tab1',status:null,program:{shell:true}},
    {pane:'p2',terminal:'t2',tab:'tab1',status:'working',program:{shell:false,agent:true}},
    {pane:'p3',terminal:'t3',tab:'tab1',status:null,program:{shell:true}},
    {pane:'p4',terminal:'t4',tab:'tab2',status:null,program:{shell:true}},
    {pane:'p5',terminal:null,tab:'tab2',mod:'files'},
  ];
  assert.deepEqual(resumablePanes(panes,terminals),[
    {pane:'p1',terminal:'t1',tab:'tab1',app:'agy',session:'conv-1',kind:'id'},
  ]);
});
