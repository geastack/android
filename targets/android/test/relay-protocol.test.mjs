// Relay GATT protocol encoder (native/GeaRelayProtocol.java.in) against an
// independent reading of examples/apps/notification-center/relay/PROTOCOL.md: the Java encoder runs
// on the desktop JVM and every message it produces must equal the bytes this
// file builds by hand from the spec. Needs a JDK (javac + java) on PATH.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const targetDir = path.resolve(here, '..')
// targets/android/build/ is the target's gitignored build output.
const workDir = path.join(targetDir, 'build', 'relay-protocol-test')
const srcDir = path.join(workDir, 'src', 'relaytest')
const classesDir = path.join(workDir, 'classes')
rmSync(workDir, { recursive: true, force: true })
mkdirSync(srcDir, { recursive: true })
mkdirSync(classesDir, { recursive: true })

const template = readFileSync(path.join(targetDir, 'native', 'GeaRelayProtocol.java.in'), 'utf8')
writeFileSync(path.join(srcDir, 'GeaRelayProtocol.java'), template.replace(/@PACKAGE@/g, 'relaytest'))

const longMessage = 'Meet at the café at 7? '.repeat(21) + '🌙🌙🌙'
const sample = {
  uid: 7,
  appId: 'com.whatsapp',
  appName: 'WhatsApp',
  title: 'Ayşe Yılmaz — family group with a long name 🌙🌙🌙🌙',
  subtitle: '',
  message: longMessage,
  time: 1764600000123,
  category: 'msg',
  flags: 0x1a,
  positiveLabel: 'Reply',
  negativeLabel: 'Clear'
}

writeFileSync(path.join(srcDir, 'Check.java'), `package relaytest;

public class Check {
  static void line(String name, byte[] bytes) { System.out.println(name + " " + GeaRelayProtocol.hex(bytes)); }

  public static void main(String[] args) {
    GeaRelayProtocol.Notification n = new GeaRelayProtocol.Notification();
    n.uid = ${sample.uid};
    n.appId = ${JSON.stringify(sample.appId)};
    n.appName = ${JSON.stringify(sample.appName)};
    n.title = ${JSON.stringify(sample.title)};
    n.subtitle = ${JSON.stringify(sample.subtitle)};
    n.message = ${JSON.stringify(sample.message)};
    n.time = ${sample.time}L;
    n.category = GeaRelayProtocol.category(${JSON.stringify(sample.category)});
    n.flags = ${sample.flags};
    n.positiveLabel = ${JSON.stringify(sample.positiveLabel)};
    n.negativeLabel = ${JSON.stringify(sample.negativeLabel)};
    byte[] added = GeaRelayProtocol.added(n);
    line("added", added);
    line("modified", GeaRelayProtocol.modified(n));
    line("removed", GeaRelayProtocol.removed(0xfffffffe));
    line("clearAll", GeaRelayProtocol.clearAll());
    line("timeSync", GeaRelayProtocol.timeSync(1764600000123L, -300));
    line("hello", GeaRelayProtocol.hello("Pixel 9 Pro"));
    int i = 0;
    for (byte[] write : GeaRelayProtocol.fragment(added, GeaRelayProtocol.MTU)) line("fragment" + (i++), write);
    i = 0;
    for (byte[] write : GeaRelayProtocol.fragment(GeaRelayProtocol.clearAll(), 23)) line("small" + (i++), write);
    String[] categories = { "call", "missed_call", "voicemail", "msg", "social", "event", "reminder", "alarm", "email", "recommendation", "workout", "transport", "navigation", "status", null };
    StringBuilder mapped = new StringBuilder();
    for (String c : categories) mapped.append(GeaRelayProtocol.category(c)).append(',');
    System.out.println("categories " + mapped);
    long[] action = GeaRelayProtocol.parseAction(new byte[] { 0x10, 7, 0, 0, (byte) 0x80, 1 });
    System.out.println("action " + action[0] + " " + action[1]);
    long[] positive = GeaRelayProtocol.parseAction(new byte[] { 0x10, 2, 1, 0, 0, 0 });
    System.out.println("positive " + positive[0] + " " + positive[1]);
    System.out.println("bad " + (GeaRelayProtocol.parseAction(new byte[] { 0x11, 0, 0, 0, 0, 0 }) == null));
  }
}
`)

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed\n${result.stdout}\n${result.stderr}`)
  return result.stdout
}

run('javac', ['--release', '8', '-encoding', 'UTF-8', '-d', classesDir, path.join(srcDir, 'GeaRelayProtocol.java'), path.join(srcDir, 'Check.java')])
const output = run('java', ['-Dfile.encoding=UTF-8', '-cp', classesDir, 'relaytest.Check'])
const lines = Object.fromEntries(output.trim().split('\n').map((line) => {
  const space = line.indexOf(' ')
  return [line.slice(0, space), line.slice(space + 1)]
}))
const bytesOf = (name) => Buffer.from(lines[name].replace(/ /g, ''), 'hex')

// --- the spec, by hand ------------------------------------------------------
function utf8Cut(text, limit) {
  // Whole code points only: never split a multi-byte sequence.
  let out = Buffer.alloc(0)
  for (const ch of text) {
    const next = Buffer.concat([out, Buffer.from(ch, 'utf8')])
    if (next.length > limit) break
    out = next
  }
  return out
}
const tlv = (tag, value) => {
  const header = Buffer.from([tag, value.length & 0xff, value.length >> 8])
  return Buffer.concat([header, value])
}
const u8 = (v) => Buffer.from([v])
const u16 = (v) => { const b = Buffer.alloc(2); b.writeInt16LE(v); return b }
const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b }
const u64 = (v) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b }
const str = (s, limit = Infinity) => utf8Cut(s, limit)

const expectedNotification = (type) => Buffer.concat([
  u8(type),
  tlv(0x01, u32(sample.uid)),
  tlv(0x02, str(sample.appId)),
  tlv(0x03, str(sample.appName)),
  tlv(0x04, str(sample.title, 64)),
  tlv(0x05, str(sample.subtitle, 64)),
  tlv(0x06, str(sample.message, 512)),
  tlv(0x07, u64(sample.time)),
  tlv(0x08, u8(4)),
  tlv(0x09, u8(sample.flags)),
  tlv(0x0a, str(sample.positiveLabel)),
  tlv(0x0b, str(sample.negativeLabel))
])

const added = bytesOf('added')
assert.deepEqual(added, expectedNotification(0x01), 'Added')
assert.deepEqual(bytesOf('modified'), expectedNotification(0x02), 'Modified')
assert.deepEqual(bytesOf('removed'), Buffer.concat([u8(0x03), tlv(0x01, u32(0xfffffffe))]), 'Removed')
assert.deepEqual(bytesOf('clearAll'), Buffer.from([0x04]), 'ClearAll')
assert.deepEqual(bytesOf('timeSync'), Buffer.concat([u8(0x05), tlv(0x0d, u64(1764600000123)), tlv(0x0c, u16(-300))]), 'TimeSync')
assert.deepEqual(bytesOf('hello'), Buffer.concat([u8(0x06), tlv(0x0e, u8(1)), tlv(0x0f, str('Pixel 9 Pro'))]), 'Hello')

// Truncation lands on code point boundaries and within the limits.
const title = utf8Cut(sample.title, 64)
assert.ok(title.length <= 64 && title.length > 60, `title cut to ${title.length}`)
assert.equal(Buffer.from(title.toString('utf8'), 'utf8').length, title.length, 'title is valid UTF-8')
const message = utf8Cut(sample.message, 512)
assert.ok(message.length <= 512 && message.length >= 509, `message cut to ${message.length}`)
assert.ok(added.length < 2048, 'message under the 2048-byte cap')

// Framing at MTU 247: 243 message bytes per write, first/last bits.
const fragments = Object.keys(lines).filter((k) => /^fragment\d+$/.test(k)).map(bytesOf)
assert.equal(fragments.length, Math.ceil(added.length / 243))
fragments.forEach((write, i) => {
  const flags = (i === 0 ? 1 : 0) | (i === fragments.length - 1 ? 2 : 0)
  assert.equal(write[0], flags, `fragment ${i} flags`)
  assert.ok(write.length <= 244, `fragment ${i} fits one ATT write at MTU 247`)
})
assert.deepEqual(Buffer.concat(fragments.map((w) => w.subarray(1))), added, 'fragments reassemble')
assert.deepEqual(bytesOf('small0'), Buffer.from([0x03, 0x04]), 'single-write message has both bits set')

assert.equal(lines.categories, '1,2,3,4,4,5,5,5,6,7,8,10,10,0,0,', 'category mapping')
assert.equal(lines.action, '2147483655 0', 'negative PerformAction, uid above 2^31')
assert.equal(lines.positive, '258 1', 'positive PerformAction')
assert.equal(lines.bad, 'true', 'non-PerformAction ignored')

console.log(`relay protocol: Added ${added.length} bytes in ${fragments.length} writes`)
console.log(`Added: ${lines.added}`)
console.log(`Hello: ${lines.hello}`)
console.log(`TimeSync: ${lines.timeSync}`)
rmSync(workDir, { recursive: true, force: true })
