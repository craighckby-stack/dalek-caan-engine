/**
 * V1 Safety System: AST Diff & Contract Gate
 * This system enforces structural integrity and API contract adherence before code mutation.
 * It leverages the TypeScript compiler API to inspect exported symbols, function/method parameter & return
 * contracts, interface/type/enum/class property schemas, syntax diagnostics, and structural drift.
 * 
 * Architectural Siphon: Inspired by 'loop-v2' (bounded mutation) and 'EMG' (self-stopping/sanitisation).
 * Ensures deterministic, safe, and auditable code evolution.
 */

import { execFileSync } from 'child_process';
import ts from 'typescript';

export interface AstDiffResult {
  passed: boolean;
  reasons: string[];
  warnings: string[];
  structuralDriftScore: number;
  originalExports: string[];
  proposedExports: string[];
  droppedExports: string[];
  addedExports: string[];
  contractChanges: string[];
  syntaxErrors: string[];
}


interface ParamContract {
  optional: boolean;
  rest: boolean;
  typeText: string; // Full TS type string, e.g., 'string | number'
}

interface CallableContract {
  kind: 'callable';
  typeParams: string; // E.g., '<T, U>'
  params: ParamContract[];
  returnType: string; // E.g., 'Promise<string>'
}

interface InterfaceMemberContract {
  optional: boolean;
  readonly: boolean;
  signature: string; // Full signature string, e.g., 'prop: string'
}

interface InterfaceContract {
  kind: 'interface';
  typeParams: string;
  heritage: string;
  members: Map<string, InterfaceMemberContract>;
}

interface TypeAliasContract {
  kind: 'type';
  typeParams: string;
  typeText: string;
}

interface EnumContract {
  kind: 'enum';
  members: Map<string, string>;
}

interface ClassContract {
  kind: 'class';
  typeParams: string;
  heritage: string;
  ctor?: CallableContract;
}

interface PropertyContract {
  kind: 'property';
  readonly: boolean;
  isStatic: boolean;
  optional: boolean;
  typeText: string;
}

interface VarContract {
  kind: 'var';
  declKind: 'const' | 'let' | 'var';
  typeText: string;
  callable?: CallableContract;
}

interface SimpleContract {
  kind: 'simple';
}

type ExportContract =
  | CallableContract
  | InterfaceContract
  | TypeAliasContract
  | EnumContract
  | ClassContract
  | PropertyContract
  | VarContract
  | SimpleContract;

const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs']);
const AST_PRINTER = ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed });

function getScriptKind(filePath: string): ts.ScriptKind | null {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts')) return ts.ScriptKind.TS;
  if (lower.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return ts.ScriptKind.JS;
  return null;
}

function normalizeAstText(node: ts.Node | undefined, sourceFile: ts.SourceFile): string {
  if (!node) return '';
  try {
    return AST_PRINTER.printNode(ts.EmitHint.Unspecified, node, sourceFile).replace(/\s+/g, ' ').trim();
  } catch {
    return node.getText(sourceFile).replace(/\s+/g, ' ').trim();
  }
}

function normalizeTypeParams(
  typeParams: ts.NodeArray<ts.TypeParameterDeclaration> | undefined,
  sourceFile: ts.SourceFile
): string {
  if (!typeParams || typeParams.length === 0) return '';
  return `<${typeParams.map((tp) => normalizeAstText(tp, sourceFile)).join(', ')}>`;
}

function normalizeHeritage(
  clauses: ts.NodeArray<ts.HeritageClause> | undefined,
  sourceFile: ts.SourceFile
): string {
  if (!clauses || clauses.length === 0) return '';
  return clauses.map((c) => normalizeAstText(c, sourceFile)).join(' ');
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  return Boolean(ts.getModifiers(node)?.some((m) => m.kind === kind));
}

function buildCallableContract(
  sig: ts.SignatureDeclarationBase,
  sourceFile: ts.SourceFile
): CallableContract {
  const params: ParamContract[] = sig.parameters.map((p) => ({
    optional: Boolean(p.questionToken || p.initializer),
    rest: Boolean(p.dotDotDotToken),
    typeText: p.type ? normalizeAstText(p.type, sourceFile) : 'any',
  }));
  return {
    kind: 'callable',
    typeParams: normalizeTypeParams(sig.typeParameters, sourceFile),
    params,
    returnType: sig.type ? normalizeAstText(sig.type, sourceFile) : '',
  };
}

function formatCallable(c: CallableContract): string {
  const ps = c.params
    .map((p, idx) => `${p.rest ? '...' : ''}p${idx}${p.optional ? '?' : ''}: ${p.typeText}`)
    .join(', ');
  return `${c.typeParams}(${ps})${c.returnType ? ` => ${c.returnType}` : ''}`;
}

function checkCallableCompatibility(
  symbol: string,
  orig: CallableContract,
  prop: CallableContract,
  issues: string[]
): void {
  if (orig.typeParams !== prop.typeParams) {
    issues.push(`${symbol} generic type parameters changed ("${orig.typeParams || 'none'}" -> "${prop.typeParams || 'none'}").`);
  }

  for (let i = 0; i < orig.params.length; i += 1) {
    const o = orig.params[i];
    const p = prop.params[i];
    if (!p) {
      issues.push(`${symbol} dropped parameter #${i + 1} (${formatCallable(orig)} -> ${formatCallable(prop)}).`);
      continue;
    }
    if (o.rest !== p.rest) {
      issues.push(`${symbol} parameter #${i + 1} rest-spread modifier changed.`);
    }
    if (o.optional && !p.optional) {
      issues.push(`${symbol} optional parameter #${i + 1} became required.`);
    }
    if (o.typeText !== p.typeText) {
      issues.push(`${symbol} parameter #${i + 1} type changed ("${o.typeText}" -> "${p.typeText}").`);
    }
  }

  // Newly added parameters are breaking unless optional/rest
  for (let i = orig.params.length; i < prop.params.length; i += 1) {
    const p = prop.params[i];
    if (!p.optional && !p.rest) {
      issues.push(`${symbol} added new required parameter #${i + 1} (${p.typeText}).`);
    }
  }

  // Return type cannot be changed or silently stripped once specified
  if (orig.returnType && orig.returnType !== prop.returnType) {
    issues.push(`${symbol} return type changed ("${orig.returnType}" -> "${prop.returnType || 'inferred'}").`);
  }
}

function extractPublicContracts(
  code: string,
  filePath: string,
  scriptKind: ts.ScriptKind
): Map<string, ExportContract> {
  const sourceFile = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, scriptKind);
  const contracts = new Map<string, ExportContract>();

  for (const stmt of sourceFile.statements) {
    if (ts.isFunctionDeclaration(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      const key = stmt.name ? `fn:${stmt.name.text}` : 'export:default';
      contracts.set(key, buildCallableContract(stmt, sourceFile));
    } else if (ts.isClassDeclaration(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      const clsName = stmt.name ? stmt.name.text : 'defaultClass';
      const classKey = hasModifier(stmt, ts.SyntaxKind.DefaultKeyword) && !stmt.name ? 'export:default' : `class:${clsName}`;
      let ctor: CallableContract | undefined;

      for (const member of stmt.members) {
        const isPrivate = hasModifier(member, ts.SyntaxKind.PrivateKeyword);
        if (isPrivate) continue;

        if (ts.isConstructorDeclaration(member)) {
          ctor = buildCallableContract(member, sourceFile);
        } else if (
          (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          contracts.set(`method:${clsName}.${member.name.text}`, buildCallableContract(member, sourceFile));
        } else if (
          ts.isPropertyDeclaration(member) &&
          member.name &&
          ts.isIdentifier(member.name)
        ) {
          if (member.initializer && (ts.isArrowFunction(member.initializer) || ts.isFunctionExpression(member.initializer))) {
            contracts.set(`method:${clsName}.${member.name.text}`, buildCallableContract(member.initializer, sourceFile));
          } else {
            contracts.set(`prop:${clsName}.${member.name.text}`, {
              kind: 'property',
              readonly: hasModifier(member, ts.SyntaxKind.ReadonlyKeyword),
              isStatic: hasModifier(member, ts.SyntaxKind.StaticKeyword),
              optional: Boolean(member.questionToken),
              typeText: member.type ? normalizeAstText(member.type, sourceFile) : '',
            });
          }
        }
      }

      contracts.set(classKey, {
        kind: 'class',
        typeParams: normalizeTypeParams(stmt.typeParameters, sourceFile),
        heritage: normalizeHeritage(stmt.heritageClauses, sourceFile),
        ctor,
      });
    } else if (ts.isInterfaceDeclaration(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      const members = new Map<string, InterfaceMemberContract>();
      for (const member of stmt.members) {
        let memberKey = '';
        let optional = false;
        let readonly = false;
        if (ts.isPropertySignature(member) && member.name) {
          memberKey = `prop:${normalizeAstText(member.name, sourceFile)}`;
          optional = Boolean(member.questionToken);
          readonly = hasModifier(member, ts.SyntaxKind.ReadonlyKeyword);
        } else if (ts.isMethodSignature(member) && member.name) {
          memberKey = `method:${normalizeAstText(member.name, sourceFile)}`;
          optional = Boolean(member.questionToken);
        } else if (ts.isIndexSignatureDeclaration(member)) {
          memberKey = `index:${member.parameters.map((p) => normalizeAstText(p.type, sourceFile)).join(',')}`;
        } else {
          memberKey = `other:${normalizeAstText(member, sourceFile)}`;
        }
        members.set(memberKey, {
          optional,
          readonly,
          signature: normalizeAstText(member, sourceFile),
        });
      }
      contracts.set(`interface:${stmt.name.text}`, {
        kind: 'interface',
        typeParams: normalizeTypeParams(stmt.typeParameters, sourceFile),
        heritage: normalizeHeritage(stmt.heritageClauses, sourceFile),
        members,
      });
    } else if (ts.isTypeAliasDeclaration(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      contracts.set(`type:${stmt.name.text}`, {
        kind: 'type',
        typeParams: normalizeTypeParams(stmt.typeParameters, sourceFile),
        typeText: normalizeAstText(stmt.type, sourceFile),
      });
    } else if (ts.isEnumDeclaration(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      const members = new Map<string, string>();
      for (const member of stmt.members) {
        const mName = normalizeAstText(member.name, sourceFile);
        const initText = member.initializer ? normalizeAstText(member.initializer, sourceFile) : '';
        members.set(mName, initText);
      }
      contracts.set(`enum:${stmt.name.text}`, {
        kind: 'enum',
        members,
      });
    } else if (ts.isVariableStatement(stmt) && hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
      const flags = stmt.declarationList.flags;
      const declKind: 'const' | 'let' | 'var' =
        (flags & ts.NodeFlags.Const) !== 0 ? 'const' : (flags & ts.NodeFlags.Let) !== 0 ? 'let' : 'var';
      for (const decl of stmt.declarationList.declarations) {
        if (ts.isIdentifier(decl.name)) {
          const callable =
            decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
              ? buildCallableContract(decl.initializer, sourceFile)
              : undefined;
          contracts.set(`var:${decl.name.text}`, {
            kind: 'var',
            declKind,
            typeText: decl.type ? normalizeAstText(decl.type, sourceFile) : '',
            callable,
          });
        }
      }
    } else if (ts.isExportDeclaration(stmt)) {
      if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
        for (const el of stmt.exportClause.elements) {
          contracts.set(`reexport:${el.name.text}`, { kind: 'simple' });
        }
      } else {
        contracts.set('reexport:*', { kind: 'simple' });
      }
    } else if (ts.isExportAssignment(stmt)) {
      contracts.set('export:default', { kind: 'simple' });
    }
  }

  return contracts;
}

function compareContracts(
  origMap: Map<string, ExportContract>,
  propMap: Map<string, ExportContract>
): string[] {
  const issues: string[] = [];

  for (const [key, orig] of origMap.entries()) {
    const prop = propMap.get(key);
    if (!prop) continue; // Dropped symbols are reported via droppedExports

    if (orig.kind !== prop.kind) {
      issues.push(`${key} changed declaration kind ("${orig.kind}" -> "${prop.kind}").`);
      continue;
    }

    switch (orig.kind) {
      case 'callable': {
        checkCallableCompatibility(key, orig, prop as CallableContract, issues);
        break;
      }
      case 'class': {
        const pCls = prop as ClassContract;
        if (orig.typeParams !== pCls.typeParams) {
          issues.push(`${key} type parameters changed.`);
        }
        if (orig.heritage !== pCls.heritage) {
          issues.push(`${key} inheritance/implements contract changed ("${orig.heritage}" -> "${pCls.heritage}").`);
        }
        if (orig.ctor && pCls.ctor) {
          checkCallableCompatibility(`${key}.constructor`, orig.ctor, pCls.ctor, issues);
        } else if (!orig.ctor && pCls.ctor && pCls.ctor.params.some((p) => !p.optional && !p.rest)) {
          issues.push(`${key} added required constructor parameter(s).`);
        }
        break;
      }
      case 'property': {
        const pProp = prop as PropertyContract;
        if (orig.isStatic !== pProp.isStatic) {
          issues.push(`${key} static modifier changed.`);
        }
        if (orig.readonly !== pProp.readonly) {
          issues.push(`${key} readonly modifier changed.`);
        }
        if (orig.typeText && orig.typeText !== pProp.typeText) {
          issues.push(`${key} property type changed ("${orig.typeText}" -> "${pProp.typeText || 'inferred'}").`);
        }
        break;
      }
      case 'interface': {
        const pIface = prop as InterfaceContract;
        if (orig.typeParams !== pIface.typeParams) {
          issues.push(`${key} type parameters changed.`);
        }
        if (orig.heritage !== pIface.heritage) {
          issues.push(`${key} heritage clause changed ("${orig.heritage}" -> "${pIface.heritage}").`);
        }
        for (const [mKey, oMember] of orig.members.entries()) {
          const pMember = pIface.members.get(mKey);
          if (!pMember) {
            issues.push(`${key} removed interface member "${mKey}".`);
          } else if (oMember.signature !== pMember.signature) {
            issues.push(`${key} modified member "${mKey}" contract ("${oMember.signature}" -> "${pMember.signature}").`);
          }
        }
        for (const [mKey, pMember] of pIface.members.entries()) {
          if (!orig.members.has(mKey) && !pMember.optional && mKey.startsWith('prop:')) {
            issues.push(`${key} added new required interface property "${mKey.slice(5)}".`);
          }
        }
        break;
      }
      case 'type': {
        const pType = prop as TypeAliasContract;
        if (orig.typeParams !== pType.typeParams || orig.typeText !== pType.typeText) {
          issues.push(`${key} type alias structure changed ("${orig.typeText}" -> "${pType.typeText}").`);
        }
        break;
      }
      case 'enum': {
        const pEnum = prop as EnumContract;
        for (const [mName, origVal] of orig.members.entries()) {
          if (!pEnum.members.has(mName)) {
            issues.push(`${key} removed enum member "${mName}".`);
          } else if (pEnum.members.get(mName) !== origVal) {
            issues.push(`${key} changed enum member "${mName}" value ("${origVal || 'auto'}" -> "${pEnum.members.get(mName) || 'auto'}").`);
          }
        }
        break;
      }
      case 'var': {
        const pVar = prop as VarContract;
        if (orig.typeText && orig.typeText !== pVar.typeText) {
          issues.push(`${key} type annotation changed ("${orig.typeText}" -> "${pVar.typeText || 'inferred'}").`);
        }
        if (orig.callable && pVar.callable) {
          checkCallableCompatibility(key, orig.callable, pVar.callable, issues);
        } else if (orig.callable && !pVar.callable) {
          issues.push(`${key} is no longer a callable function expression.`);
        }
        break;
      }
      case 'simple':
        break;
    }
  }

  return issues;
}

function collectSyntaxDiagnostics(code: string, filePath: string, scriptKind: ts.ScriptKind): string[] {
  const isDts = filePath.toLowerCase().endsWith('.d.ts');
  const sourceFile = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, scriptKind);
  const rawParseDiags = (sourceFile as unknown as { parseDiagnostics?: ts.DiagnosticWithLocation[] }).parseDiagnostics;
  if (Array.isArray(rawParseDiags) && rawParseDiags.length > 0) {
    const parseErrors = rawParseDiags.filter((d) => d.category === ts.DiagnosticCategory.Error);
    if (parseErrors.length > 0) {
      return parseErrors.slice(0, 5).map((d) => {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, ' ');
        if (d.file && typeof d.start === 'number') {
          const { line } = d.file.getLineAndCharacterOfPosition(d.start);
          return `Line ${line + 1}: ${msg}`;
        }
        return msg;
      });
    }
  }

  // TypeScript's transpileModule deliberately skips emit for declaration files (.d.ts)
  // and throws "Debug Failure. Output generation failed" if called on declaration files.
  if (isDts) {
    return [];
  }

  try {
    const isJsx = scriptKind === ts.ScriptKind.TSX || scriptKind === ts.ScriptKind.JSX;
    const result = ts.transpileModule(code, {
      fileName: filePath,
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        ...(isJsx ? { jsx: ts.JsxEmit.ReactJSX } : {}),
        isolatedModules: true,
        skipLibCheck: true,
      },
    });

    const diagnostics = result.diagnostics || [];
    return diagnostics
      .filter((d) => d.category === ts.DiagnosticCategory.Error)
      .slice(0, 5)
      .map((d) => {
        const msg = ts.flattenDiagnosticMessageText(d.messageText, ' ');
        if (d.file && typeof d.start === 'number') {
          const { line } = d.file.getLineAndCharacterOfPosition(d.start);
          return `Line ${line + 1}: ${msg}`;
        }
        return msg;
      });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    if (!errMsg.includes('Output generation failed')) {
      return [`Syntax transpile error: ${errMsg.slice(0, 160)}`];
    }
    return [];
  }
}

const SUSPICIOUS_BRANDING_RE = /(?:powered\s+by\s+(?:chatgpt|claude|gpt-4)|lorem\s+ipsum\s+dolor)/i;

function extractPythonTopLevelSymbols(code: string): string[] {
  const symbols: string[] = [];
  const lines = code.split('\n');
  for (const line of lines) {
    const fnMatch = line.match(/^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/);
    if (fnMatch) {
      symbols.push(`def:${fnMatch[1]}`);
      continue;
    }
    const clsMatch = line.match(/^class\s+([A-Za-z_]\w*)\b/);
    if (clsMatch) {
      symbols.push(`class:${clsMatch[1]}`);
    }
  }
  return Array.from(new Set(symbols));
}

function collectPythonSyntaxDiagnostics(code: string): string[] {
  try {
    execFileSync('python3', ['-c', 'import ast, sys; ast.parse(sys.stdin.read())'], {
      input: code,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 5000,
    });
    return [];
  } catch (err: unknown) {
    const e = err as { code?: string; stderr?: string | Buffer; message?: string };
    if (e.code === 'ENOENT' || e.code === 'EACCES') {
      return [];
    }
    const stderr = typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8') || e.message || 'Python syntax error';
    const compact = stderr
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-3)
      .join(' | ');
    return [compact || 'Python SyntaxError'];
  }
}

function evaluatePythonAstDiff(original: string, proposed: string): AstDiffResult {
  const reasons: string[] = [];
  const warnings: string[] = [];

  const origSymbols = original.trim().length > 0 ? extractPythonTopLevelSymbols(original) : [];
  const propSymbols = extractPythonTopLevelSymbols(proposed);
  const propSet = new Set(propSymbols);
  const origSet = new Set(origSymbols);

  const droppedExports = origSymbols.filter((s) => !propSet.has(s));
  const addedExports = propSymbols.filter((s) => !origSet.has(s));

  if (droppedExports.length > 0) {
    reasons.push(`Python top-level symbol(s) dropped: ${droppedExports.slice(0, 6).join(', ')}`);
  }

  const syntaxErrors = collectPythonSyntaxDiagnostics(proposed);
  if (syntaxErrors.length > 0) {
    reasons.push(`Python syntax error(s): ${syntaxErrors.join(' | ')}`);
  }

  if (SUSPICIOUS_BRANDING_RE.test(proposed) && !SUSPICIOUS_BRANDING_RE.test(original)) {
    reasons.push('Unauthorized placeholder or external branding injection detected in proposed Python file.');
  }

  const unionSize = new Set([...origSymbols, ...propSymbols]).size;
  const symmetricDiff = droppedExports.length + addedExports.length;
  const structuralDriftScore = unionSize > 0 ? Math.min(1, symmetricDiff / Math.max(1, origSymbols.length)) : 0;

  return {
    passed: reasons.length === 0,
    reasons,
    warnings,
    structuralDriftScore: Number(structuralDriftScore.toFixed(2)),
    originalExports: origSymbols,
    proposedExports: propSymbols,
    droppedExports,
    addedExports,
    contractChanges: [],
    syntaxErrors,
  };
}

const SHELL_EXTENSIONS = new Set(['.sh', '.bash']);

function collectShellSyntaxDiagnostics(code: string): string[] {
  try {
    execFileSync('bash', ['-n'], {
      input: code,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 5000,
    });
    return [];
  } catch (err: unknown) {
    const e = err as { code?: string; stderr?: string | Buffer; message?: string };
    if (e.code === 'ENOENT' || e.code === 'EACCES') {
      return [];
    }
    const stderr = typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8') || e.message || 'Shell syntax error';
    const compact = stderr
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-3)
      .join(' | ');
    return [compact || 'Shell syntax error'];
  }
}

function evaluateShellAstDiff(original: string, proposed: string): AstDiffResult {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const syntaxErrors = collectShellSyntaxDiagnostics(proposed);
  if (syntaxErrors.length > 0) {
    reasons.push(`Shell syntax error(s): ${syntaxErrors.join(' | ')}`);
  }

  if (SUSPICIOUS_BRANDING_RE.test(proposed) && !SUSPICIOUS_BRANDING_RE.test(original)) {
    reasons.push('Unauthorized placeholder or external branding injection detected in proposed shell script.');
  }

  return {
    passed: reasons.length === 0,
    reasons,
    warnings,
    structuralDriftScore: 0,
    originalExports: [],
    proposedExports: [],
    droppedExports: [],
    addedExports: [],
    contractChanges: [],
    syntaxErrors,
  };
}

export function evaluateAstDiff(
  filePath: string,
  original: string,
  proposed: string
): AstDiffResult {
  try {
    const lower = filePath.toLowerCase();
    if (lower.endsWith('.py')) {
      return evaluatePythonAstDiff(original, proposed);
    }

    if ([...SHELL_EXTENSIONS].some((ext) => lower.endsWith(ext))) {
      return evaluateShellAstDiff(original, proposed);
    }

    const hasTsExt = [...TS_EXTENSIONS].some((ext) => lower.endsWith(ext));
    const scriptKind = hasTsExt ? getScriptKind(filePath) : null;

    if (!scriptKind) {
      return {
        passed: true,
        reasons: [],
        warnings: [],
        structuralDriftScore: 0,
        originalExports: [],
        proposedExports: [],
        droppedExports: [],
        addedExports: [],
        contractChanges: [],
        syntaxErrors: [],
      };
    }

    const reasons: string[] = [];
    const warnings: string[] = [];

    const origContracts = extractPublicContracts(original, filePath, scriptKind);
    const propContracts = extractPublicContracts(proposed, filePath, scriptKind);

    const origSymbols = [...origContracts.keys()];
    const propSymbols = [...propContracts.keys()];

    const droppedExports = origSymbols.filter((s) => !propContracts.has(s));
    const addedExports = propSymbols.filter((s) => !origContracts.has(s));

    if (droppedExports.length > 0) {
      reasons.push(`Public API symbol(s) dropped: ${droppedExports.slice(0, 6).join(', ')}`);
    }

    const contractChanges = compareContracts(origContracts, propContracts);
    if (contractChanges.length > 0) {
      reasons.push(`Public API contract incompatibility: ${contractChanges.slice(0, 4).join(' | ')}`);
    }

    const unionSize = new Set([...origSymbols, ...propSymbols]).size;
    const symmetricDiff = droppedExports.length + addedExports.length;
    const structuralDriftScore = unionSize > 0 ? Math.min(1, symmetricDiff / Math.max(1, origSymbols.length)) : 0;

    if (origSymbols.length >= 4 && structuralDriftScore > 0.65) {
      warnings.push(
        `High AST structural drift (${Math.round(structuralDriftScore * 100)}% symbol churn relative to original API).`
      );
    }

    const syntaxErrors = collectSyntaxDiagnostics(proposed, filePath, scriptKind);
    if (syntaxErrors.length > 0) {
      reasons.push(`TypeScript syntax error(s): ${syntaxErrors.join(' | ')}`);
    }

    if (SUSPICIOUS_BRANDING_RE.test(proposed) && !SUSPICIOUS_BRANDING_RE.test(original)) {
      reasons.push('Unauthorized placeholder or external branding injection detected in proposed AST.');
    }

    return {
      passed: reasons.length === 0,
      reasons,
      warnings,
      structuralDriftScore: Number(structuralDriftScore.toFixed(2)),
      originalExports: origSymbols,
      proposedExports: propSymbols,
      droppedExports,
      addedExports,
      contractChanges,
      syntaxErrors,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      passed: false,
      reasons: [`AST inspection diagnostic error: ${msg.slice(0, 200)}`],
      warnings: [],
      structuralDriftScore: 1,
      originalExports: [],
      proposedExports: [],
      droppedExports: [],
      addedExports: [],
      contractChanges: [],
      syntaxErrors: [msg.slice(0, 200)],
    };
  }
}
