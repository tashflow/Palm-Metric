import AdmZip from 'adm-zip';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';

const rootDir = process.cwd();
const adminDir = '/tmp/stage04m2/admin';

if (!fs.existsSync(adminDir)) {
  fs.mkdirSync(adminDir, { recursive: true });
  const adminZip = path.join(rootDir, 'palm-metric-stage04n-admin.zip');
  if (fs.existsSync(adminZip)) {
    new AdmZip(adminZip).extractAllTo(adminDir, true);
    console.log('Extracted admin source to /tmp/stage04m2/admin');
  }
}

function createZipArchive(sourceDir, outZipName) {
  const zip = new AdmZip();
  const excludedDirs = new Set(['node_modules', 'dist', '.git', '.firebase', 'tmp', '.agents', '.aistudio', '.github']);
  const excludedExts = new Set(['.zip', '.sha256']);

  function addRecursive(dir, zipFolder) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (excludedDirs.has(entry.name) || entry.name.startsWith('.')) continue;
        addRecursive(fullPath, path.posix.join(zipFolder, entry.name));
      } else if (entry.isFile()) {
        if (
          excludedExts.has(path.extname(entry.name)) ||
          entry.name.startsWith('.env') ||
          entry.name.includes('private')
        ) {
          continue;
        }
        zip.addLocalFile(fullPath, zipFolder);
      }
    }
  }

  addRecursive(sourceDir, '');
  const outPath = path.join(rootDir, outZipName);
  zip.writeZip(outPath);

  const stats = fs.statSync(outPath);
  const fileBuffer = fs.readFileSync(outPath);
  const sha256 = crypto.createHash('sha256').update(fileBuffer).digest('hex');
  fs.writeFileSync(`${outPath}.sha256`, `${sha256}  ${outZipName}\n`, 'utf8');

  const verifiedZip = new AdmZip(outPath);
  const entries = verifiedZip.getEntries().filter((e) => !e.isDirectory);
  console.log(`Successfully created ${outZipName} (${entries.length} files, ${stats.size} bytes, SHA-256: ${sha256})`);
  return { outPath, entryCount: entries.length, sizeBytes: stats.size, sha256, entries };
}

console.log('Building Stage 04N.1 Verified Archives...');
const custResult = createZipArchive(rootDir, 'palm-metric-stage04n1-customer.zip');
const admResult = createZipArchive(adminDir, 'palm-metric-stage04n1-admin.zip');

// Write manifest summaries
const manifestData = {
  customer: {
    filename: 'palm-metric-stage04n1-customer.zip',
    fileCount: custResult.entryCount,
    sizeBytes: custResult.sizeBytes,
    sha256: custResult.sha256,
  },
  admin: {
    filename: 'palm-metric-stage04n1-admin.zip',
    fileCount: admResult.entryCount,
    sizeBytes: admResult.sizeBytes,
    sha256: admResult.sha256,
  },
};

fs.writeFileSync(
  path.join(rootDir, 'STAGE_04N1_ARCHIVE_VERIFICATION.json'),
  JSON.stringify(manifestData, null, 2),
  'utf8',
);
console.log('Stage 04N.1 archive generation and JSON verification complete.');
