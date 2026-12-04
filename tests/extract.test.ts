import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { extractText } from '@/server/rag/extract';
import { compactAttachmentText } from '@/server/agent/history';

async function makeDocx(text: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('attachment text extraction', () => {
  it('extracts Chinese text from DOCX instead of decoding the ZIP as UTF-8', async () => {
    const buffer = await makeDocx('会议纪要：确认行动项与负责人。');
    const text = await extractText({
      buffer,
      mime: 'application/octet-stream',
      name: '转写结果.docx',
    });
    expect(text).toContain('会议纪要');
    expect(text).toContain('负责人');
    expect(text).not.toContain('PK');
  });

  it('keeps both head and tail when an attachment exceeds the inline budget', () => {
    const text = 'HEAD-' + '中'.repeat(30_000) + '-TAIL';
    const compacted = compactAttachmentText(text, 2_000);
    expect(compacted.startsWith('HEAD-')).toBe(true);
    expect(compacted.endsWith('-TAIL')).toBe(true);
    expect(compacted).toContain('附件中间省略');
    expect(compacted.length).toBeLessThanOrEqual(2_200);
  });

  it('still extracts plain text files', async () => {
    const text = await extractText({
      buffer: Buffer.from('纯文本会议记录', 'utf8'),
      mime: 'text/plain',
      name: 'meeting.txt',
    });
    expect(text).toBe('纯文本会议记录');
  });
});
