import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

test('inspection runs only fixed reads, reports partial failure and refuses arguments',()=>{
const r=spawnSync('python3',['-I','-c',`
import runpy, sys, subprocess
from unittest.mock import patch
m=runpy.run_path('deploy/homelab/adguard/exit-node-check.py')
with patch('subprocess.run') as run:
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
