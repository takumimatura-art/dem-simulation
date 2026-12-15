import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { zipSync } from 'three/examples/jsm/libs/fflate.module.js';
import {
  Parsed3MFResult,
  parse3MFBuffer,
  parseMeshBuffer,
  parseSTLBuffer,
} from '../src/renderer/threeMFLoader';

interface XmlAttr {
  name: string;
  value: string;
}

class SimpleXmlElement {
  public readonly nodeName: string;
  public readonly attributes: XmlAttr[];
  public readonly children: SimpleXmlElement[] = [];
  public textContent = '';
  private readonly attrMap = new Map<string, string>();

  constructor(nodeName: string, attributes: XmlAttr[]) {
    this.nodeName = nodeName;
    this.attributes = attributes;
    for (const attr of attributes) {
      this.attrMap.set(attr.name, attr.value);
    }
  }

  public getAttribute(name: string): string | null {
    return this.attrMap.get(name) ?? null;
  }

  public querySelector(selector: string): SimpleXmlElement | null {
    const matches = this.querySelectorAll(selector);
    return matches.length > 0 ? matches[0] : null;
  }

  public querySelectorAll(selector: string): SimpleXmlElement[] {
    const parts = selector.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return [];

    let frontier: SimpleXmlElement[] = [this];
    for (const tag of parts) {
      const target = tag.toLowerCase();
      const nextFrontier: SimpleXmlElement[] = [];
      const seen = new Set<SimpleXmlElement>();

      const collect = (node: SimpleXmlElement): void => {
        for (const child of node.children) {
          if (child.nodeName.toLowerCase() === target && !seen.has(child)) {
            seen.add(child);
            nextFrontier.push(child);
          }
          collect(child);
        }
      };

      for (const root of frontier) {
        collect(root);
      }
      frontier = nextFrontier;
    }

    return frontier;
  }
}

function parseXmlToDocument(xml: string): {
  documentElement: SimpleXmlElement;
  querySelector: (sel: string) => SimpleXmlElement | null;
  querySelectorAll: (sel: string) => SimpleXmlElement[];
} {
  const rootWrapper = new SimpleXmlElement('#document', []);
  const stack: SimpleXmlElement[] = [rootWrapper];
  let idx = 0;

  while (idx < xml.length) {
    const lt = xml.indexOf('<', idx);
    if (lt === -1) {
      stack[stack.length - 1].textContent += xml.slice(idx);
      break;
    }
    if (lt > idx) {
      stack[stack.length - 1].textContent += xml.slice(idx, lt);
    }

    if (xml.startsWith('<?', lt)) {
      const endPi = xml.indexOf('?>', lt + 2);
      idx = endPi === -1 ? xml.length : endPi + 2;
      continue;
    }

    if (xml.startsWith('<!--', lt)) {
      const endComment = xml.indexOf('-->', lt + 4);
      idx = endComment === -1 ? xml.length : endComment + 3;
      continue;
    }

    const gt = xml.indexOf('>', lt + 1);
    if (gt === -1) break;

    const rawTag = xml.slice(lt + 1, gt).trim();
    idx = gt + 1;

    if (rawTag.startsWith('/')) {
      if (stack.length > 1) {
        stack.pop();
      }
      continue;
    }

    const selfClosing = rawTag.endsWith('/');
    const tagBody = selfClosing ? rawTag.slice(0, -1).trim() : rawTag;
    const spaceMatch = /\s/.exec(tagBody);
    const tagName = spaceMatch ? tagBody.slice(0, spaceMatch.index) : tagBody;
    const attrText = spaceMatch ? tagBody.slice(spaceMatch.index) : '';

    const attrs: XmlAttr[] = [];
    const attrRegex = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = attrRegex.exec(attrText)) !== null) {
      attrs.push({ name: m[1], value: m[2] ?? m[3] ?? '' });
    }

    const el = new SimpleXmlElement(tagName, attrs);
    stack[stack.length - 1].children.push(el);
    if (!selfClosing) {
      stack.push(el);
    }
  }

  const docEl = rootWrapper.children[0] ?? new SimpleXmlElement('parsererror', []);
  return {
    documentElement: docEl,
    querySelector: (sel: string) => rootWrapper.querySelector(sel),
    querySelectorAll: (sel: string) => rootWrapper.querySelectorAll(sel),
  };
}

class NodeTestDOMParser {
  public parseFromString(str: string, _mimeType: string): ReturnType<typeof parseXmlToDocument> {
    return parseXmlToDocument(str);
  }
}

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>`;

const RELS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>`;

function build3MFArchiveBuffer(modelXml: string): ArrayBuffer {
  const enc = new TextEncoder();
  const zipped = zipSync({
    '[Content_Types].xml': enc.encode(CONTENT_TYPES_XML),
    '_rels/.rels': enc.encode(RELS_XML),
    '3D/3dmodel.model': enc.encode(modelXml),
  });
  return zipped.buffer.slice(
    zipped.byteOffset,
    zipped.byteOffset + zipped.byteLength
  ) as ArrayBuffer;
}

const ASYMMETRIC_BOX_VERTICES: ReadonlyArray<readonly [number, number, number]> = [
  [10, 2, -2], // 0
  [30, 2, -2], // 1
  [30, 6, -2], // 2
  [10, 6, -2], // 3
  [10, 2, 8],  // 4
  [30, 2, 8],  // 5
  [30, 6, 8],  // 6
  [10, 6, 8],  // 7
];

const ASYMMETRIC_BOX_INDICES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1], [0, 3, 2], // -Z face
  [4, 5, 6], [4, 6, 7], // +Z face
  [0, 4, 7], [0, 7, 3], // -X face
  [1, 2, 6], [1, 6, 5], // +X face
  [0, 1, 5], [0, 5, 4], // -Y face
  [3, 7, 6], [3, 6, 2], // +Y face
];

type Vec3Tuple = readonly [number, number, number];
type TriTuple = readonly [Vec3Tuple, Vec3Tuple, Vec3Tuple];

function getAsymmetricBoxTriangles(includeDegenerate = false): TriTuple[] {
  const tris: TriTuple[] = ASYMMETRIC_BOX_INDICES.map(([i0, i1, i2]) => [
    ASYMMETRIC_BOX_VERTICES[i0],
    ASYMMETRIC_BOX_VERTICES[i1],
    ASYMMETRIC_BOX_VERTICES[i2],
  ]);
  if (includeDegenerate) {
    tris.push([
      ASYMMETRIC_BOX_VERTICES[0],
      ASYMMETRIC_BOX_VERTICES[0],
      ASYMMETRIC_BOX_VERTICES[1],
    ]);
  }
  return tris;
}

/**
 * Builds an off-center rectangular box with distinct extents along X, Y, Z:
 * - X in [10, 30] (span = 20)
 * - Y in [2, 6]   (span = 4)
 * - Z in [-2, 8]  (span = 10)
 * Optionally appends a degenerate zero-area triangle to verify filtering.
 */
function buildAsymmetricBoxModelXml(includeDegenerate = false): string {
  const triangles = includeDegenerate
    ? [...ASYMMETRIC_BOX_INDICES, [0, 0, 1] as const]
    : ASYMMETRIC_BOX_INDICES;

  const vXml = ASYMMETRIC_BOX_VERTICES
    .map(([x, y, z]) => `          <vertex x="${x}" y="${y}" z="${z}" />`)
    .join('\n');
  const tXml = triangles
    .map(([v1, v2, v3]) => `          <triangle v1="${v1}" v2="${v2}" v3="${v3}" />`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
${vXml}
        </vertices>
        <triangles>
${tXml}
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" />
  </build>
</model>`;
}

function buildBinarySTLBuffer(
  triangles: ReadonlyArray<TriTuple>,
  headerText = 'Binary STL test mesh'
): ArrayBuffer {
  const buf = new ArrayBuffer(84 + triangles.length * 50);
  const bytes = new Uint8Array(buf);
  const headerBytes = new TextEncoder().encode(headerText);
  bytes.set(headerBytes.subarray(0, 80), 0);

  const view = new DataView(buf);
  view.setUint32(80, triangles.length, true);

  let offset = 84;
  for (const [a, b, c] of triangles) {
    // Normal (3 x float32)
    view.setFloat32(offset, 0, true);
    view.setFloat32(offset + 4, 0, true);
    view.setFloat32(offset + 8, 1, true);
    // Vertex A
    view.setFloat32(offset + 12, a[0], true);
    view.setFloat32(offset + 16, a[1], true);
    view.setFloat32(offset + 20, a[2], true);
    // Vertex B
    view.setFloat32(offset + 24, b[0], true);
    view.setFloat32(offset + 28, b[1], true);
    view.setFloat32(offset + 32, b[2], true);
    // Vertex C
    view.setFloat32(offset + 36, c[0], true);
    view.setFloat32(offset + 40, c[1], true);
    view.setFloat32(offset + 44, c[2], true);
    // Attribute byte count
    view.setUint16(offset + 48, 0, true);
    offset += 50;
  }

  return buf;
}

function buildAsciiSTLBuffer(
  triangles: ReadonlyArray<TriTuple>,
  solidName = 'ascii_box'
): ArrayBuffer {
  const facets = triangles
    .map(
      ([a, b, c]) =>
        `  facet normal 0 0 1\n    outer loop\n` +
        `      vertex ${a[0]} ${a[1]} ${a[2]}\n` +
        `      vertex ${b[0]} ${b[1]} ${b[2]}\n` +
        `      vertex ${c[0]} ${c[1]} ${c[2]}\n` +
        `    endloop\n  endfacet`
    )
    .join('\n');
  const stlText = `solid ${solidName}\n${facets}\nendsolid ${solidName}\n`;
  const encoded = new TextEncoder().encode(stlText);
  return encoded.buffer.slice(
    encoded.byteOffset,
    encoded.byteOffset + encoded.byteLength
  ) as ArrayBuffer;
}

function assertBoxCenteredAndScaled(
  result: Parsed3MFResult,
  expectedTriCount: number,
  expectedSpanX: number,
  expectedSpanY: number,
  expectedSpanZ: number
): void {
  expect(result.triangleCount).toBe(expectedTriCount);
  expect(result.triangles.length).toBe(expectedTriCount * 9);

  const cx = (result.bounds.minX + result.bounds.maxX) * 0.5;
  const cy = (result.bounds.minY + result.bounds.maxY) * 0.5;
  const cz = (result.bounds.minZ + result.bounds.maxZ) * 0.5;
  expect(cx).toBeCloseTo(0, 4);
  expect(cy).toBeCloseTo(0, 4);
  expect(cz).toBeCloseTo(0, 4);

  const spanX = result.bounds.maxX - result.bounds.minX;
  const spanY = result.bounds.maxY - result.bounds.minY;
  const spanZ = result.bounds.maxZ - result.bounds.minZ;
  expect(spanX).toBeCloseTo(expectedSpanX, 4);
  expect(spanY).toBeCloseTo(expectedSpanY, 4);
  expect(spanZ).toBeCloseTo(expectedSpanZ, 4);

  for (let i = 0; i < result.triangles.length; i++) {
    expect(Number.isFinite(result.triangles[i])).toBe(true);
  }
}

describe('3MF Loader Verification Suite', () => {
  const hadDOMParser = typeof globalThis.DOMParser !== 'undefined';
  const originalDOMParser = globalThis.DOMParser;

  beforeAll(() => {
    if (!hadDOMParser) {
      (globalThis as unknown as { DOMParser: typeof NodeTestDOMParser }).DOMParser =
        NodeTestDOMParser;
    }
  });

  afterAll(() => {
    if (!hadDOMParser) {
      delete (globalThis as unknown as { DOMParser?: unknown }).DOMParser;
    } else {
      globalThis.DOMParser = originalDOMParser;
    }
  });

  describe('Valid .3mf Archive Parsing, Centering, Scaling & Coordinate Conversion', () => {
    it('parses triangles, centers at (0,0,0), scales to targetMaxSpan, and converts zUpToYUp=true', () => {
      const buffer = build3MFArchiveBuffer(buildAsymmetricBoxModelXml(false));
      const result = parse3MFBuffer(buffer, {
        name: 'Asymmetric Box',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
        scale: 1.0,
      });

      expect(result.name).toBe('Asymmetric Box');
      expect(result.triangleCount).toBe(12);
      expect(result.triangles.length).toBe(12 * 9);

      // Centered at (0, 0, 0)
      const cx = (result.bounds.minX + result.bounds.maxX) * 0.5;
      const cy = (result.bounds.minY + result.bounds.maxY) * 0.5;
      const cz = (result.bounds.minZ + result.bounds.maxZ) * 0.5;
      expect(cx).toBeCloseTo(0, 4);
      expect(cy).toBeCloseTo(0, 4);
      expect(cz).toBeCloseTo(0, 4);

      // Original spans: X=20, Y=4, Z=10 -> after Z-up->Y-up: X=20, Y=10, Z=4
      // Uniform scale = 8.0 / 20 = 0.4 -> X=8.0, Y=4.0, Z=1.6
      const spanX = result.bounds.maxX - result.bounds.minX;
      const spanY = result.bounds.maxY - result.bounds.minY;
      const spanZ = result.bounds.maxZ - result.bounds.minZ;
      expect(spanX).toBeCloseTo(8.0, 4);
      expect(spanY).toBeCloseTo(4.0, 4);
      expect(spanZ).toBeCloseTo(1.6, 4);

      for (let i = 0; i < result.triangles.length; i++) {
        expect(Number.isFinite(result.triangles[i])).toBe(true);
      }
    });

    it('preserves Y and Z axes when zUpToYUp=false and applies custom scale multiplier', () => {
      const buffer = build3MFArchiveBuffer(buildAsymmetricBoxModelXml(false));
      const result = parse3MFBuffer(buffer, {
        name: 'Y-Up Box',
        zUpToYUp: false,
        targetMaxSpan: 8.0,
        scale: 0.5,
      });

      expect(result.triangleCount).toBe(12);

      // Original spans without rotation: X=20, Y=4, Z=10
      // Uniform scale = (8.0 / 20) * 0.5 = 0.2 -> X=4.0, Y=0.8, Z=2.0
      const spanX = result.bounds.maxX - result.bounds.minX;
      const spanY = result.bounds.maxY - result.bounds.minY;
      const spanZ = result.bounds.maxZ - result.bounds.minZ;
      expect(spanX).toBeCloseTo(4.0, 4);
      expect(spanY).toBeCloseTo(0.8, 4);
      expect(spanZ).toBeCloseTo(2.0, 4);
    });

    it('filters out degenerate zero-area triangles while keeping valid triangles', () => {
      const buffer = build3MFArchiveBuffer(buildAsymmetricBoxModelXml(true));
      const result = parse3MFBuffer(buffer, { name: 'Filtered Box' });

      // 12 valid box triangles + 1 degenerate triangle -> 12 kept
      expect(result.triangleCount).toBe(12);
      expect(result.triangles.length).toBe(12 * 9);
    });
  });

  describe('Error Handling', () => {
    it('throws a descriptive error for empty or non-ArrayBuffer inputs', () => {
      expect(() => parse3MFBuffer(new ArrayBuffer(0), { name: 'empty.3mf' })).toThrow(
        /Invalid or empty \.3mf archive buffer/
      );
      expect(() =>
        parse3MFBuffer(null as unknown as ArrayBuffer, { name: 'null.3mf' })
      ).toThrow(/Invalid or empty \.3mf archive buffer/);
    });

    it('throws a descriptive error for invalid scale or targetMaxSpan options', () => {
      const buffer = build3MFArchiveBuffer(buildAsymmetricBoxModelXml(false));
      expect(() => parse3MFBuffer(buffer, { scale: 0 })).toThrow(/Invalid mesh scale/);
      expect(() => parse3MFBuffer(buffer, { scale: -1 })).toThrow(/Invalid mesh scale/);
      expect(() => parse3MFBuffer(buffer, { targetMaxSpan: 0 })).toThrow(
        /Invalid targetMaxSpan/
      );
    });

    it('throws a descriptive error for corrupt non-ZIP buffer bytes', () => {
      const invalid = new Uint8Array([0x50, 0x4b, 0x00, 0xff, 0x12, 0x34, 0x56]).buffer;
      expect(() => parse3MFBuffer(invalid, { name: 'corrupt.3mf' })).toThrow(
        /Failed to parse \.3mf archive "corrupt\.3mf"/
      );
    });

    it('throws a descriptive error when ZIP lacks _rels/.rels relationship metadata', () => {
      const enc = new TextEncoder();
      const zipped = zipSync({
        '3D/3dmodel.model': enc.encode(buildAsymmetricBoxModelXml(false)),
      });
      const buf = zipped.buffer.slice(
        zipped.byteOffset,
        zipped.byteOffset + zipped.byteLength
      ) as ArrayBuffer;

      expect(() => parse3MFBuffer(buf, { name: 'missing-rels.3mf' })).toThrow(
        /Failed to parse \.3mf archive "missing-rels\.3mf"/
      );
    });

    it('throws a descriptive error when .3mf model contains zero triangles', () => {
      const emptyModelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0" />
          <vertex x="1" y="0" z="0" />
          <vertex x="0" y="1" z="0" />
        </vertices>
        <triangles></triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" />
  </build>
</model>`;
      const buf = build3MFArchiveBuffer(emptyModelXml);
      expect(() => parse3MFBuffer(buf, { name: 'empty-mesh.3mf' })).toThrow(
        /No valid triangles found in \.3mf archive "empty-mesh\.3mf"/
      );
    });
  });

  describe('Binary & ASCII STL Parsing, Magic-Byte Auto-Detection & Error Handling', () => {
    it('parses Binary STL via parseSTLBuffer and parseMeshBuffer, centering, scaling, and converting zUpToYUp', () => {
      const binBuf = buildBinarySTLBuffer(getAsymmetricBoxTriangles(false));

      const r1 = parseSTLBuffer(binBuf, {
        name: 'hopper.stl',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
        scale: 1.0,
      });
      expect(r1.name).toBe('hopper.stl');
      assertBoxCenteredAndScaled(r1, 12, 8.0, 4.0, 1.6);

      const r2 = parseMeshBuffer(binBuf, {
        name: 'hopper.stl',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
        scale: 1.0,
      });
      expect(r2.name).toBe('hopper.stl');
      assertBoxCenteredAndScaled(r2, 12, 8.0, 4.0, 1.6);

      // zUpToYUp = false with scale = 0.5
      const r3 = parseSTLBuffer(binBuf, {
        name: 'hopper-yup.stl',
        zUpToYUp: false,
        targetMaxSpan: 8.0,
        scale: 0.5,
      });
      assertBoxCenteredAndScaled(r3, 12, 4.0, 0.8, 2.0);
    });

    it('filters degenerate triangles in Binary STL', () => {
      const binBuf = buildBinarySTLBuffer(getAsymmetricBoxTriangles(true));
      const result = parseSTLBuffer(binBuf, {
        name: 'filtered.stl',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
      });
      assertBoxCenteredAndScaled(result, 12, 8.0, 4.0, 1.6);
    });

    it('parses ASCII STL via parseSTLBuffer and parseMeshBuffer without requiring DOMParser', () => {
      const asciiBuf = buildAsciiSTLBuffer(getAsymmetricBoxTriangles(false));

      const prevDOMParser = (globalThis as { DOMParser?: unknown }).DOMParser;
      delete (globalThis as { DOMParser?: unknown }).DOMParser;
      try {
        const r1 = parseSTLBuffer(asciiBuf, {
          name: 'ascii-hopper.stl',
          zUpToYUp: true,
          targetMaxSpan: 8.0,
        });
        expect(r1.name).toBe('ascii-hopper.stl');
        assertBoxCenteredAndScaled(r1, 12, 8.0, 4.0, 1.6);

        const r2 = parseMeshBuffer(asciiBuf, {
          name: 'ascii-hopper.stl',
          zUpToYUp: false,
          targetMaxSpan: 8.0,
          scale: 0.5,
        });
        assertBoxCenteredAndScaled(r2, 12, 4.0, 0.8, 2.0);
      } finally {
        if (prevDOMParser !== undefined) {
          (globalThis as { DOMParser?: unknown }).DOMParser = prevDOMParser;
        }
      }
    });

    it('auto-detects .3mf (ZIP PK magic bytes) vs Binary/ASCII STL inside parseMeshBuffer regardless of filename', () => {
      const threeMfBuf = build3MFArchiveBuffer(buildAsymmetricBoxModelXml(false));
      const binStlBuf = buildBinarySTLBuffer(getAsymmetricBoxTriangles(false));
      const asciiStlBuf = buildAsciiSTLBuffer(getAsymmetricBoxTriangles(false));

      const res3mf = parseMeshBuffer(threeMfBuf, {
        name: 'unnamed-archive',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
      });
      assertBoxCenteredAndScaled(res3mf, 12, 8.0, 4.0, 1.6);

      const resBin = parseMeshBuffer(binStlBuf, {
        name: 'unnamed-binary',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
      });
      assertBoxCenteredAndScaled(resBin, 12, 8.0, 4.0, 1.6);

      const resAscii = parseMeshBuffer(asciiStlBuf, {
        name: 'unnamed-ascii',
        zUpToYUp: true,
        targetMaxSpan: 8.0,
      });
      assertBoxCenteredAndScaled(resAscii, 12, 8.0, 4.0, 1.6);
    });

    it('throws descriptive errors for empty, corrupt, truncated, or zero-triangle STL buffers', () => {
      expect(() => parseSTLBuffer(new ArrayBuffer(0), { name: 'empty.stl' })).toThrow(
        /Invalid or empty \.stl file buffer/
      );
      expect(() => parseMeshBuffer(new ArrayBuffer(0), { name: 'empty.mesh' })).toThrow(
        /Invalid or empty \.stl file buffer/
      );

      // Zero-triangle Binary STL (84 bytes, uint32 = 0)
      const zeroBin = buildBinarySTLBuffer([]);
      expect(() => parseSTLBuffer(zeroBin, { name: 'zero.stl' })).toThrow(
        /No valid triangles found in \.stl file "zero\.stl"/
      );

      // Truncated Binary STL (claims 5 triangles, only 84 bytes present)
      const truncated = new ArrayBuffer(84);
      new DataView(truncated).setUint32(80, 5, true);
      expect(() => parseSTLBuffer(truncated, { name: 'truncated.stl' })).toThrow(
        /(Failed to parse|No valid triangles)/
      );

      // Corrupt short binary bytes
      const shortGarbage = new Uint8Array([0x01, 0x02, 0x03, 0xff, 0xfe]).buffer;
      expect(() => parseSTLBuffer(shortGarbage, { name: 'garbage.stl' })).toThrow(
        /(Failed to parse|No valid triangles)/
      );
      expect(() => parseMeshBuffer(shortGarbage, { name: 'garbage.stl' })).toThrow(
        /(Failed to parse|No valid triangles)/
      );

      // Zero-facet ASCII STL
      const emptyAscii = buildAsciiSTLBuffer([], 'empty_solid');
      expect(() => parseSTLBuffer(emptyAscii, { name: 'empty-ascii.stl' })).toThrow(
        /(Failed to parse \.stl file|No valid triangles found)/
      );
    });

    it('preserves real millimeter dimensions & CAD origin in scaleMode="real-mm" and separates rotating and stationary parts', () => {
      // Primary box: X=[0, 200] mm, Y=[0, 40] mm, Z=[0, 100] mm (maxDim = 200 mm >= 25 -> 100mm-per-unit = 0.01)
      const rotorBuf = buildBinarySTLBuffer(getAsymmetricBoxTriangles(false));
      // Extra stationary part shifted to X=[300, 500] mm
      const statorTris = getAsymmetricBoxTriangles(false).map((t) => [
        [t[0][0] + 300, t[0][1], t[0][2]],
        [t[1][0] + 300, t[1][1], t[1][2]],
        [t[2][0] + 300, t[2][1], t[2][2]],
      ] as [[number, number, number], [number, number, number], [number, number, number]]);
      const statorBuf = buildBinarySTLBuffer(statorTris);

      const res = parseMeshBuffer(rotorBuf, {
        name: 'rotor.stl',
        zUpToYUp: false,
        scale: 1.0,
        scaleMode: 'real-mm',
        unitConversion: '100mm-per-unit',
        preserveOrigin: true,
        extraParts: [
          {
            id: 'extra-stator',
            name: 'stator_hood.stl',
            rawBuffer: statorBuf,
            role: 'stationary',
          },
        ],
      });

      // getAsymmetricBoxTriangles(false) spans X=[10, 30] mm -> * 0.01 = [0.1, 0.3] m; stator shifted +300 mm -> [3.1, 3.3] m
      expect(res.appliedScaleFactor).toBeCloseTo(0.01, 6);
      expect(res.parts).toHaveLength(2);
      expect(res.parts[0].role).toBe('rotating');
      expect(res.parts[0].bounds.minX).toBeCloseTo(0.1, 5);
      expect(res.parts[0].bounds.maxX).toBeCloseTo(0.3, 5);
      expect(res.parts[1].id).toBe('extra-stator');
      expect(res.parts[1].role).toBe('stationary');
      expect(res.parts[1].bounds.minX).toBeCloseTo(3.1, 5);
      expect(res.parts[1].bounds.maxX).toBeCloseTo(3.3, 5);
      expect(res.mmPerSimUnit).toBeCloseTo(100, 5);
      expect(res.metersPerSimUnit).toBeCloseTo(0.1, 6);

      // Verify auto mode with referenceMaxMm=180 calibrates mmPerSimUnit so 7.2 sim units = 180 mm (25 mm / sim unit)
      const autoCalibrated = parseMeshBuffer(rotorBuf, {
        name: 'rotor.stl',
        zUpToYUp: false,
        scale: 1.0,
        scaleMode: 'auto',
        referenceMaxMm: 180,
      });
      const autoSpanX = autoCalibrated.bounds.maxX - autoCalibrated.bounds.minX;
      expect(autoSpanX).toBeCloseTo(7.2, 5);
      expect(autoCalibrated.referenceMaxMm).toBeCloseTo(180, 5);
      expect(autoCalibrated.mmPerSimUnit).toBeCloseTo(25, 5);
      expect(autoCalibrated.metersPerSimUnit).toBeCloseTo(0.025, 6);
      expect(autoSpanX * autoCalibrated.mmPerSimUnit).toBeCloseTo(180, 4);
    });

    it('defaults new CAD loads to SI real size (real-mm + 1000mm=1m)', () => {
      // 180 x 120 x 120 mm box
      const verts: Vec3Tuple[] = [
        [0, 0, 0], [180, 0, 0], [180, 120, 0], [0, 120, 0],
        [0, 0, 120], [180, 0, 120], [180, 120, 120], [0, 120, 120],
      ];
      const tris = ASYMMETRIC_BOX_INDICES.map(([i0, i1, i2]) => [
        verts[i0], verts[i1], verts[i2],
      ] as TriTuple);
      const buf = buildBinarySTLBuffer(tris);
      const res = parseMeshBuffer(buf, { name: 'box180.stl', zUpToYUp: false });
      expect(res.scaleMode).toBe('real-mm');
      expect(res.resolvedUnitConversion).toBe('1000mm-per-m');
      expect(res.mmPerUnit).toBeCloseTo(1000, 6);
      expect(res.bounds.maxX - res.bounds.minX).toBeCloseTo(0.18, 6);
      expect(res.bounds.maxY - res.bounds.minY).toBeCloseTo(0.12, 6);
      expect(res.bounds.maxZ - res.bounds.minZ).toBeCloseTo(0.12, 6);

      // Legacy restoration keeps the old auto-fit scale for the same file.
      const legacy = parseMeshBuffer(buf, {
        name: 'box180.stl',
        zUpToYUp: false,
        legacyUnitFallback: true,
      });
      expect(legacy.scaleMode).toBe('auto');
      expect(legacy.bounds.maxX - legacy.bounds.minX).toBeCloseTo(7.2, 5);
    });
  });
});
