import assert from 'node:assert/strict';
import {test} from 'node:test';
import net from 'node:net';
import {once} from 'node:events';
import {EventEmitter} from 'node:events';
import {sendViaLan,createLanSender} from '../services/printerTransportLan.js';

test('LAN printing delivers every byte and closes gracefully when the printer replies with status first', {timeout:10000}, async () => {
    const bytes=Buffer.concat([Buffer.from('SYNTHETIC PRINT ONLY\n'),Buffer.alloc(12608,0x41)]),connections=new Set();
    let received;
    const incoming=new Promise(resolve=>{received=resolve;});
    const server=net.createServer(socket=>{
        connections.add(socket);
        const chunks=[];
        // Real receipt interfaces can send status before consuming print data.
        socket.write(Buffer.from([0x12]));
        socket.on('data',chunk=>chunks.push(chunk));
        socket.on('end',()=>{socket.end();received({bytes:Buffer.concat(chunks),graceful:true});});
        socket.on('error',error=>received({bytes:Buffer.concat(chunks),graceful:false,error:error.code}));
        socket.on('close',()=>connections.delete(socket));
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    try {
        await sendViaLan(bytes,'127.0.0.1',server.address().port);
        const result=await incoming;
        assert.equal(result.graceful,true,`The printer received a reset: ${result.error}`);
        assert.deepEqual(result.bytes,bytes);
    } finally {
        for(const socket of connections)socket.destroy();
        await new Promise(resolve=>server.close(resolve));
    }
});

function fixture() {
    class Socket extends EventEmitter {
        setTimeout(value) { this.timeout=value; }
        connect(port,host,callback) { this.target={port,host}; this.connected=callback; }
        end(buffer,callback) { this.bytes=Buffer.from(buffer); this.ended=(this.ended||0)+1; this.flushed=callback; }
        destroy() { this.destroyed=(this.destroyed||0)+1; }
    }
    const socket=new Socket(); let connections=0;
    const send=createLanSender({createSocket:()=>{connections++;return socket;},timeoutMs:50});
    return {socket,send,connections:()=>connections};
}

test('LAN send waits for graceful closure after flushing, consumes status and submits the job once', async () => {
    const f=fixture(),bytes=Buffer.from('fixture-only'),pending=f.send(bytes,'127.0.0.1',9100);
    f.socket.connected(); f.socket.emit('data',Buffer.from([0x12])); f.socket.flushed();
    let complete=false;pending.then(()=>{complete=true;});await Promise.resolve();
    assert.equal(complete,false);assert.ok(f.socket.listenerCount('data')>0);
    f.socket.emit('close',false);await pending;
    assert.deepEqual(f.socket.bytes,bytes);assert.equal(f.socket.ended,1);assert.equal(f.connections(),1);
});

test('A printer leaving its read side open cannot hold the queue forever or trigger a resend', async () => {
    const f=fixture(),pending=f.send(Buffer.from('fixture-only'),'127.0.0.1',9100);
    f.socket.connected();f.socket.flushed();f.socket.emit('timeout');await pending;
    assert.equal(f.socket.destroyed,1);assert.equal(f.socket.ended,1);assert.equal(f.connections(),1);
});

test('A LAN connection timeout before the write completes rejects without reporting submission', async () => {
    const f=fixture(),pending=f.send(Buffer.from('fixture-only'),'127.0.0.1',9100);
    const rejected=assert.rejects(pending,error=>error.statusCode===504);
    f.socket.emit('timeout');await rejected;assert.equal(f.socket.ended,undefined);assert.equal(f.connections(),1);
});

test('A peer closing before the write is flushed is a visible failure', async () => {
    const f=fixture(),pending=f.send(Buffer.from('fixture-only'),'127.0.0.1',9100);
    const rejected=assert.rejects(pending,error=>error.statusCode===502);
    f.socket.connected();f.socket.emit('close',false);await rejected;assert.equal(f.connections(),1);
});

for(const flushed of [false,true]) test(`A LAN failure preserves its error and never resends (flushed=${flushed})`,async()=>{
    const f=fixture(),pending=f.send(Buffer.from('fixture-only'),'127.0.0.1',9100);
    const rejected=assert.rejects(pending,error=>error.statusCode===502&&/synthetic reset/.test(error.message));
    if(flushed){f.socket.connected();f.socket.flushed();}
    f.socket.emit('error',new Error('synthetic reset'));await rejected;
    f.socket.emit('close',true);assert.equal(f.connections(),1);assert.equal(f.socket.ended||0,flushed?1:0);
});
