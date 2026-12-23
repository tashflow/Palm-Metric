import AdmZip from 'adm-zip';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const adminSourceDir = '/tmp/stage04m2/admin';

if (!fs.existsSync(adminSourceDir)) {
  throw new Error(`Missing Admin source directory at ${adminSourceDir}`);
}

const EXCLUDED_DIRS = new Set([
  'node_modules',
  'dist',
  '.git',
  '.firebase',
  'tmp',
  '.agents',
  '.aistudio',
  '.github',
]);
const EXCLUDED_EXTS = new Set(['.zip', '.sha256']);

function shouldIncludeFile(name, isCustomerRoot) {
  if (EXCLUDED_EXTS.has(path.extname(name))) return false;
  if (name === '.env.example') return true;
  if (name.startsWith('.env')) return false;
  if (name.toLowerCase().includes('private')) return false;
  if (isCustomerRoot && name.startsWith('STAGE_04N21_')) return false;
  return true;
}

function createZipArchive(sourceDir, outZipName, isCustomerRoot = false) {
  const zip = new AdmZip();

  function addRecursive(dir, zipFolder) {
    const entries = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
        addRecursive(fullPath, path.posix.join(zipFolder, entry.name));
      } else if (entry.isFile()) {
        if (!shouldIncludeFile(entry.name, isCustomerRoot)) continue;
        zip.addLocalFile(fullPath, zipFolder);
      }
    }
  }

  addRecursive(sourceDir, '');
  const outPath = path.join(rootDir, outZipName);
  zip.writeZip(outPath);

  const buffer = fs.readFileSync(outPath);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  fs.writeFileSync(`${outPath}.sha256`, `${sha256}  ${outZipName}\n`, 'utf8');

  return inspectArchive(outZipName, true);
}

function inspectArchive(zipName, includeManifest = false) {
  const fullPath = path.join(rootDir, zipName);
  const stats = fs.statSync(fullPath);
  const buffer = fs.readFileSync(fullPath);
  const zipSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  const zip = new AdmZip(fullPath);
  const files = zip
    .getEntries()
    .filter((e) => !e.isDirectory)
    .sort((a, b) => a.entryName.localeCompare(b.entryName));

  const contentHash = crypto.createHash('sha256');
  const fileManifest = [];
  for (const entry of files) {
    const data = entry.getData();
    const fHash = crypto.createHash('sha256').update(data).digest('hex');
    contentHash.update(`${entry.entryName}:${data.length}:${fHash}\n`);
    if (includeManifest) {
      fileManifest.push({
        path: entry.entryName,
        sizeBytes: data.length,
        sha256: fHash,
      });
    }
  }

  return {
    filename: zipName,
    fileCount: files.length,
    sizeBytes: stats.size,
    mtimeIso: stats.mtime.toISOString(),
    sha256: zipSha256,
    contentDigest: contentHash.digest('hex'),
    hasEnvExample: files.some((e) => e.entryName === '.env.example'),
    hasNodeModules: files.some((e) => e.entryName.startsWith('node_modules/')),
    hasPackageJson: files.some((e) => e.entryName === 'package.json'),
    hasSparkRules: files.some((e) => e.entryName === 'firestore.spark.rules'),
    hasProdRules: files.some((e) => e.entryName === 'firestore.rules'),
    ...(includeManifest ? { files: fileManifest } : {}),
  };
}

console.log('Building Stage 04N.2.1 Authoritative Archives...');
const customer04n21 = createZipArchive(rootDir, 'palm-metric-stage04n21-customer.zip', true);
const admin04n21 = createZipArchive(adminSourceDir, 'palm-metric-stage04n21-admin.zip', false);

const historicalNames = [
  'palm-metric-stage04l-runnable.zip',
  'palm-metric-stage04l1-runnable.zip',
  'palm-metric-stage04m2-customer.zip',
  'palm-metric-stage04m2-admin.zip',
  'palm-metric-stage04n-customer.zip',
  'palm-metric-stage04n-admin.zip',
  'palm-metric-stage04n1-customer.zip',
  'palm-metric-stage04n1-admin.zip',
  'palm-metric-stage04n2-customer.zip',
  'palm-metric-stage04n2-admin.zip',
];

const historical = {};
for (const name of historicalNames) {
  if (fs.existsSync(path.join(rootDir, name))) {
    historical[name] = inspectArchive(name, false);
  }
}

const manifest = {
  stage: '04N.2.1',
  generatedAtIso: new Date().toISOString(),
  firebaseProject: 'palm-metric-app',
  firestoreDatabase: '(default)',
  canonicalBaseline: {
    customer: customer04n21,
    admin: admin04n21,
  },
  historicalArchives: historical,
  absentExternalClaimedHashes: [
    {
      role: 'alternative_customer_claimed_in_04n2_report',
      claimedFileCount: 109,
      claimedSizeBytes: 28141602,
      claimedSha256: '1ed5781e6526a1b29aa40c84d299b515f1b6d9a84050055feeb0e55cf98be351',
      presentInWorkspaceOrTmp: false,
      resolution:
        'Not present anywhere in container (/app/applet or /tmp). Reflects external/unverified packaging run (likely upstream Palm-Metric ~108-109 files without Stage 04M.2-04N.2 artifacts). Rejected from canonical baseline.',
    },
    {
      role: 'alternative_admin_claimed_in_04n2_report',
      claimedFileCount: 87,
      claimedSizeBytes: 1870040,
      claimedSha256: 'e449dfcfbcf88ba0382e7faa726d06562752dd367438ad6ec2199902c5189efc',
      presentInWorkspaceOrTmp: false,
      resolution:
        'Not present anywhere in container (/app/applet or /tmp). Reflects external/unverified packaging run (+23 extra files beyond 64-file Admin tree). Rejected from canonical baseline.',
    },
  ],
};

fs.writeFileSync(
  path.join(rootDir, 'STAGE_04N21_SHA256_MANIFEST.json'),
  `${JSON.stringify(manifest, null, 2)}\n`,
  'utf8',
);

console.log(
  JSON.stringify(
    {
      stage: manifest.stage,
      customer: {
        filename: customer04n21.filename,
        fileCount: customer04n21.fileCount,
        sizeBytes: customer04n21.sizeBytes,
        sha256: customer04n21.sha256,
        contentDigest: customer04n21.contentDigest,
      },
      admin: {
        filename: admin04n21.filename,
        fileCount: admin04n21.fileCount,
        sizeBytes: admin04n21.sizeBytes,
        sha256: admin04n21.sha256,
        contentDigest: admin04n21.contentDigest,
      },
      historicalCount: Object.keys(historical).length,
    },
    null,
    2,
  ),
);
