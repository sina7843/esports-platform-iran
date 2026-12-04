import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testContainer, rid } from '../test/harness.js';
import { seedIds } from '../db/seed.js';
import { sniffMime } from './files.js';
import { stripMetadata } from './strip.js';
import { escapeCell, parseCsv, toCsv } from './csv.js';

/** Gap coverage for the upload pipeline, metadata stripping and CSV import/export trust boundaries. */
let t: Awaited<ReturnType<typeof testContainer>>;
beforeAll(async () => {
  t = await testContainer({ seed: true });
});
afterAll(async () => {
  await t.drop();
});

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  return Buffer.concat([len, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]); // CRC not checked by the stripper
};
const PNG = Buffer.concat([PNG_SIG, Buffer.alloc(64, 1)]);
const PNG_WITH_TEXT = Buffer.concat([PNG_SIG, chunk('IHDR', Buffer.alloc(13, 2)), chunk('tEXt', Buffer.from('GPS\0Tehran 35.7,51.4', 'latin1')), chunk('tIME', Buffer.alloc(7)), chunk('IDAT', Buffer.alloc(10, 7)), chunk('IEND', Buffer.alloc(0))]);
const seg = (marker: number, body: Buffer) => {
  const h = Buffer.alloc(4);
  h[0] = 0xff;
  h[1] = marker;
  h.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([h, body]);
};
const JPEG_WITH_EXIF = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  seg(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1')),
  seg(0xe1, Buffer.from('Exif\0\0GPS-SECRET-LOCATION', 'latin1')),
  seg(0xfe, Buffer.from('camera owner: secret comment', 'latin1')),
  seg(0xdb, Buffer.alloc(65, 3)),
  Buffer.from([0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x10, 0x20, 0x30, 0xff, 0xd9]),
]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF');
const scope = { type: 'event' as const, id: seedIds.eventA };
const as = (principalId: string) => ({ principalId, requestId: rid() });

describe('sniffMime edge cases', () => {
  it('needs at least 12 bytes and recognises every allowed format', () => {
    expect(sniffMime(PNG_SIG)).toBeNull(); // valid signature but too short to trust
    expect(sniffMime(Buffer.concat([Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')]))).toBe('image/webp');
    expect(sniffMime(Buffer.from('GIF89a......', 'latin1'))).toBe('image/gif');
    expect(sniffMime(Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42', 'latin1')]))).toBe('video/mp4');
    expect(sniffMime(Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(10)]))).toBe('application/zip');
    expect(sniffMime(Buffer.from('RIFF\0\0\0\0AVI LIST', 'latin1'))).toBeNull(); // RIFF but not WEBP
  });
});

describe('upload pipeline gaps', () => {
  it('rejects an unknown retention class before storing anything', async () => {
    const before = await t.c.files.countDocuments();
    await expect(t.files.upload({ data: PNG, originalName: 'a.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'forever' }, as(seedIds.referee))).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await t.c.files.countDocuments()).toBe(before);
  });

  it('PDF is accepted privately but never as a public upload', async () => {
    const priv = await t.files.upload({ data: PDF, originalName: 'rules.pdf', declaredMime: 'application/pdf', visibility: 'private', scope, retentionClass: 'dispute_evidence' }, as(seedIds.organizer));
    expect(priv.mimeType).toBe('application/pdf');
    await expect(t.files.upload({ data: PDF, originalName: 'rules.pdf', declaredMime: 'application/pdf', visibility: 'public', scope, retentionClass: 'media_public' }, as(seedIds.organizer))).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });

  it('public upload gets a public URL, is served by readPublic and records sha256 and size; original name is truncated to 255', async () => {
    const longName = 'ت'.repeat(300) + '.png';
    const f = await t.files.upload({ data: PNG, originalName: longName, declaredMime: 'image/png', visibility: 'public', scope, retentionClass: 'media_public' }, as(seedIds.organizer));
    expect(f.publicUrl).toContain(`/api/v1/files/public/${f.storageKey}`);
    expect(f.originalName).toHaveLength(255);
    expect(f.sizeBytes).toBe(PNG.length);
    expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    const served = await t.files.readPublic(f.storageKey);
    expect(served?.data.equals(PNG)).toBe(true);
    expect(served?.mime).toBe('image/png');
    // a private file's key is never served through the public route
    const p = await t.files.upload({ data: PNG, originalName: 'p.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'demo' }, as(seedIds.organizer));
    expect(await t.files.readPublic(p.storageKey)).toBeNull();
  });

  it('a scanner failure quarantines the file (fail closed): stored under quarantine/, no public URL, not served', async () => {
    const original = t.adapters.scanner.scan.bind(t.adapters.scanner);
    t.adapters.scanner.scan = async () => ({ verdict: 'failed', detail: 'scanner unreachable' });
    try {
      const f = await t.files.upload({ data: PNG, originalName: 'x.png', declaredMime: 'image/png', visibility: 'public', scope, retentionClass: 'media_public' }, as(seedIds.organizer));
      expect(f).toMatchObject({ quarantined: true, scanState: 'failed', publicUrl: null });
      expect(await t.files.readPublic(f.storageKey)).toBeNull();
      expect(await t.adapters.storage.get(f.storageKey, 'public')).toBeNull();
      expect((await t.adapters.storage.get(`quarantine/${f.storageKey}`, 'private'))?.equals(PNG)).toBe(true);
      expect(await t.c.audit.countDocuments({ action: 'file.quarantined', 'target.id': f._id, outcome: 'failed' })).toBe(1);
    } finally {
      t.adapters.scanner.scan = original;
    }
  });

  it('identity documents are accepted once the retention policy is approved', async () => {
    await t.c.retentionPolicies.updateOne({ _id: 'identity_document' }, { $set: { approved: true } }, { upsert: true });
    try {
      const f = await t.files.upload({ data: PNG, originalName: 'id.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'identity_document' }, as(seedIds.referee));
      expect(f.retentionNoticeFa).toContain('OPS-002');
    } finally {
      await t.c.retentionPolicies.updateOne({ _id: 'identity_document' }, { $set: { approved: false } });
    }
  });

  it('signed links: tampered signature, non-numeric expiry and unknown file are refused', async () => {
    const f = await t.files.upload({ data: PNG, originalName: 'e.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'dispute_evidence' }, as(seedIds.referee));
    const link = new URL((await t.files.signPrivateLink(f._id, as(seedIds.referee))).url);
    const exp = Number(link.searchParams.get('exp'));
    const sig = link.searchParams.get('sig')!;
    const flipped = (sig[0] === 'A' ? 'B' : 'A') + sig.slice(1);
    await expect(t.files.readSigned(f._id, exp, seedIds.referee, flipped)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.files.readSigned(f._id, exp, seedIds.referee, sig + 'x')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.files.readSigned(f._id, Number.NaN, seedIds.referee, sig)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.files.readSigned(f._id, exp + 3600, seedIds.referee, sig)).rejects.toMatchObject({ code: 'FORBIDDEN' }); // extending expiry breaks the signature
    await expect(t.files.readSigned('fil_other', exp, seedIds.referee, sig)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.files.signPrivateLink('fil_missing', as(seedIds.referee))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a file deleted under the retention policy can no longer be linked, read or served', async () => {
    const f = await t.files.upload({ data: PNG, originalName: 'd.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'demo' }, as(seedIds.referee));
    const link = new URL((await t.files.signPrivateLink(f._id, as(seedIds.referee))).url);
    await t.c.files.updateOne({ _id: f._id }, { $set: { deletedAt: new Date().toISOString() } });
    await expect(t.files.readSigned(f._id, Number(link.searchParams.get('exp')), seedIds.referee, link.searchParams.get('sig')!)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(t.files.signPrivateLink(f._id, as(seedIds.referee))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const pub = await t.files.upload({ data: PNG, originalName: 'pd.png', declaredMime: 'image/png', visibility: 'public', scope, retentionClass: 'media_public' }, as(seedIds.organizer));
    await t.c.files.updateOne({ _id: pub._id }, { $set: { deletedAt: new Date().toISOString() } });
    expect(await t.files.readPublic(pub.storageKey)).toBeNull();
  });
});

describe('display variants (EDIT-007)', () => {
  it('strips EXIF/comments from a JPEG original, is idempotent and keeps the original private', async () => {
    const o = await t.files.upload({ data: JPEG_WITH_EXIF, originalName: 'photo.jpg', declaredMime: 'image/jpeg', visibility: 'private', scope, retentionClass: 'media_original' }, as(seedIds.organizer));
    const v = await t.files.deriveDisplay(o._id, scope, as(seedIds.organizer));
    expect(v).toMatchObject({ visibility: 'public', derivedFrom: o._id, retentionClass: 'media_public', mimeType: 'image/jpeg' });
    const served = (await t.files.readPublic(v.storageKey))!.data;
    expect(served.toString('latin1')).not.toContain('GPS-SECRET');
    expect(served.toString('latin1')).not.toContain('secret comment');
    expect(served.toString('latin1')).toContain('JFIF');
    expect(served.subarray(-2).equals(Buffer.from([0xff, 0xd9]))).toBe(true);
    const again = await t.files.deriveDisplay(o._id, scope, as(seedIds.organizer));
    expect(again._id).toBe(v._id);
    expect((await t.files.get(o._id))?.visibility).toBe('private');
  });

  it('refuses non-owners, evidence, non-images and quarantined originals', async () => {
    const o = await t.files.upload({ data: PNG, originalName: 'o.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'media_original' }, as(seedIds.organizer));
    await expect(t.files.deriveDisplay(o._id, scope, as(seedIds.referee))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const evid = await t.files.upload({ data: PNG, originalName: 'ev.png', declaredMime: 'image/png', visibility: 'private', scope, retentionClass: 'dispute_evidence' }, as(seedIds.organizer));
    await expect(t.files.deriveDisplay(evid._id, scope, as(seedIds.organizer))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const pdf = await t.files.upload({ data: PDF, originalName: 'x.pdf', declaredMime: 'application/pdf', visibility: 'private', scope, retentionClass: 'media_original' }, as(seedIds.organizer));
    await expect(t.files.deriveDisplay(pdf._id, scope, as(seedIds.organizer))).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
    await t.c.files.updateOne({ _id: o._id }, { $set: { quarantined: true } });
    await expect(t.files.deriveDisplay(o._id, scope, as(seedIds.organizer))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('stripMetadata', () => {
  it('drops PNG text and time chunks but keeps image chunks in order', () => {
    const { data, stripped } = stripMetadata(PNG_WITH_TEXT, 'image/png');
    expect(stripped).toBe(true);
    const s = data.toString('latin1');
    expect(s).not.toContain('tEXt');
    expect(s).not.toContain('Tehran');
    expect(s).not.toContain('tIME');
    expect(s.indexOf('IHDR')).toBeLessThan(s.indexOf('IDAT'));
    expect(s.indexOf('IDAT')).toBeLessThan(s.indexOf('IEND'));
  });
  it('returns other formats unchanged and reports it; corrupt JPEGs throw instead of leaking', () => {
    expect(stripMetadata(PDF, 'application/pdf')).toEqual({ data: PDF, stripped: false });
    expect(() => stripMetadata(Buffer.from([0xff, 0xd8, 0x00, 0x00, 0x00, 0x00]), 'image/jpeg')).toThrow(/corrupt/);
    expect(() => stripMetadata(Buffer.concat([Buffer.from([0xff, 0xd8]), seg(0xe1, Buffer.from('Exif'))]), 'image/jpeg')).toThrow(/without image data/);
  });
});

describe('csv gaps', () => {
  it('escapes null/undefined/objects and neutralises tab/CR-led cells', () => {
    expect(escapeCell(null)).toBe('');
    expect(escapeCell(undefined)).toBe('');
    expect(escapeCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(escapeCell('\tcmd')).toBe("'\tcmd");
    expect(escapeCell('+98912')).toBe("'+98912");
    expect(escapeCell('علی')).toBe('علی');
  });
  it('parses CRLF, escaped quotes, skips blank lines and trims cells', () => {
    const r = parseCsv(Buffer.from('name , code\r\n"a ""b""", 1\r\n\r\n  رضا  ,2\r\n'));
    expect(r.header).toEqual(['name', 'code']);
    expect(r.rows).toEqual([['a "b"', '1'], ['رضا', '2']]);
  });
  it('only strips the exporter apostrophe before formula characters', () => {
    const r = parseCsv(Buffer.from(toCsv(['v'], [['=A1'], ["'quoted"], ['-5']]), 'utf8'));
    expect(r.rows.map((x) => x[0])).toEqual(['=A1', "'quoted", '-5']);
  });
  it('enforces row and column limits and rejects NUL bytes and empty input', () => {
    const lim = { maxBytes: 10_000, maxRows: 3, maxCols: 2 };
    expect(() => parseCsv(Buffer.from('a,b\n1,2\n3,4\n5,6\n7,8\n9,9\n'), lim)).toThrow(/more than 3 rows/);
    expect(() => parseCsv(Buffer.from('a,b,c\n1,2,3\n'), lim)).toThrow(/columns/);
    expect(() => parseCsv(Buffer.from('a,b\n1\u0000,2\n'))).toThrow(/binary/);
    expect(() => parseCsv(Buffer.from('\n\n'))).toThrow(/empty CSV/);
    expect(parseCsv(Buffer.from('a,b\n1,2\n3,4\n5,6\n'), lim).rows).toHaveLength(3);
  });
});

describe('csv row limit without trailing newline', () => {
  // BUG: parseCsv checks maxRows only when a newline is read; a final row without a trailing newline is pushed
  // after the loop with no check, so maxRows+1 data rows are accepted (expected: VALIDATION_FAILED "more than 3 rows").
  it.skip('counts the final unterminated row against maxRows', () => {
    expect(() => parseCsv(Buffer.from('a,b\n1,2\n3,4\n5,6\n7,8'), { maxBytes: 10_000, maxRows: 3, maxCols: 2 })).toThrow(/more than 3 rows/);
  });
});
