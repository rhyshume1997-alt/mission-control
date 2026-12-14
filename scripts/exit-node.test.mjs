import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('inspection runs only fixed reads, reports partial failure and refuses arguments',()=>{
const r=spawnSync('python3',['-I','-c',`
import runpy, sys, subprocess
from unittest.mock import patch
m=runpy.run_path('deploy/homelab/adguard/exit-node-check.py')
with patch('subprocess.run') as run, patch.dict(m['main'].__globals__, {'inspect': lambda args: 0}):
    sys.argv=['inspect','--apply']
    assert m['main']()==2 and not run.called
    sys.argv=['inspect']
    run.side_effect=[FileNotFoundError(),subprocess.TimeoutExpired('read',15)]+[None]*9
    assert m['main']()==1
    assert [' '.join(c.args[0]) for c in run.call_args_list]==[
        'sysctl net.ipv4.ip_forward net.ipv6.conf.all.forwarding net.ipv6.conf.default.forwarding',
        'ip -4 route show table all','ip -6 route show table all','ip -6 addr show','ss -lntu',
        'nft list ruleset','iptables-save','ip6tables-save',
        'docker --host unix:///var/run/docker.sock ps --format {{.Names}} {{.Ports}}',
        'tailscale ip','tailscale serve status']
    assert all(c.kwargs==dict(stdin=subprocess.DEVNULL,check=True,timeout=15) for c in run.call_args_list)
    run.side_effect=None
    assert m['main']()==0
`],{encoding:'utf8'});
assert.equal(r.status,0,r.stderr);
});

test('mock procfs covers interfaces, optional force flags, unsafe trials and exact rollback', () => {
  const r = spawnSync('python3', ['-I', '-c', `
import contextlib, io, json, runpy, sys, tempfile
from pathlib import Path
from unittest.mock import patch
m = runpy.run_path('deploy/homelab/adguard/exit-node-check.py')
links = [(1, 'lo'), (3, 'vlan.7'), (5, 'docker0')]
with tempfile.TemporaryDirectory() as folder, patch('socket.if_nameindex', return_value=links) as inventory, patch('subprocess.run') as run:
    root = Path(folder)
    for family in ('ipv4', 'ipv6'):
        for name in ('lo', 'vlan.7', 'docker0', 'all', 'default'):
            directory = root / family / 'conf' / name
            directory.mkdir(parents=True)
            fields = ['forwarding', 'accept_redirects']
            fields += ['send_redirects', 'rp_filter'] if family == 'ipv4' else ['accept_ra', 'disable_ipv6']
            for field in fields:
                (directory / field).write_text('1' if field == 'forwarding' else '0')
    global4 = root / 'ipv4/ip_forward'
    global4.write_text('1')
    original = m['snapshot']
    def check(mode='--snapshot', baseline='', expected=0):
        output = io.StringIO()
        with patch.dict(m['inspect'].__globals__, {'snapshot': lambda: original(root)}), patch.object(sys, 'stdin', io.StringIO(baseline)), contextlib.redirect_stdout(output):
            sys.argv = ['inspect', mode]
            assert m['main']() == expected, mode
        return output.getvalue()
    old = check()
    assert json.loads(old)['ipv6']['vlan.7']['force_forwarding'] is None
    check('--verify', old)
    flags = [x / 'force_forwarding' for x in (root / 'ipv6/conf').iterdir()]
    flags[0].write_text('0')
    check(expected=1)
    for f in flags: f.write_text('0')
    check('--verify', old, 1)
    baseline = check()
    check('--verify', baseline)
    check('--verify', '{}', 1)
    check('--verify', 'malformed', 1)
    for f in root.rglob('*'):
        if not f.is_file(): continue
        previous = f.read_text()
        f.write_text('1' if previous == '0' else '0')
        check('--verify', baseline, 1)
        f.write_text(previous)
    for f in (global4, root / 'ipv6/conf/all/forwarding'):
        f.write_text('0')
        check(expected=1)
        f.write_text('1')
    inventory.return_value = [(8, 'lo')] + links[1:]
    check('--verify', baseline, 1)
    inventory.return_value = links
    flags[0].write_text('2')
    check(expected=1)
    flags[0].write_text('0')
    inventory.side_effect = [links, links[:-1]]
    check(expected=1)
    inventory.side_effect = None
    (root / 'ipv4/conf/lo/forwarding').unlink()
    check(expected=1)
    assert not run.called
`], {encoding: 'utf8'});
  assert.equal(r.status, 0, r.stderr);
});
