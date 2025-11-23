// Backend server para IA IDE con acceso al sistema de archivos
const express = require('express');
const cors = require('cors');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const { exec } = require('child_process');
const { promisify } = require('util');
const session = require('express-session');
const passport = require('passport');
const GitHubStrategy = require('passport-github2').Strategy;
require('dotenv').config();

const execPromise = promisify(exec);
const app = express();
const PORT = process.env.PORT || 5001;

// Middleware
app.use(cors({
  origin: process.env.VITE_FRONTEND_URL || 'http://localhost:5000',
  credentials: true
}));
app.use(express.json({ limit: '50mb' }));

// Session configuration
app.use(session({
  secret: process.env.SESSION_SECRET || 'your-secret-key-change-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    maxAge: 24 * 60 * 60 * 1000 // 24 hours
  }
}));

// Passport initialization
app.use(passport.initialize());
app.use(passport.session());

// Passport GitHub Strategy
passport.use(new GitHubStrategy({
    clientID: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    callbackURL: process.env.GITHUB_CALLBACK_URL
  },
  function(accessToken, refreshToken, profile, done) {
    // Guardar el accessToken en el perfil del usuario
    profile.accessToken = accessToken;
    return done(null, profile);
  }
));

passport.serializeUser(function(user, done) {
  done(null, user);
});

passport.deserializeUser(function(obj, done) {
  done(null, obj);
});

// Store current project path
let currentProjectPath = '';

// ============================================
// GITHUB OAUTH ROUTES
// ============================================

// Iniciar autenticación con GitHub
app.get('/auth/github',
  passport.authenticate('github', { scope: ['user:email', 'repo'] })
);

// Callback de GitHub
app.get('/auth/github/callback',
  passport.authenticate('github', { failureRedirect: '/' }),
  function(req, res) {
    // Redirigir al frontend con éxito
    res.redirect(process.env.VITE_FRONTEND_URL || 'http://localhost:5000');
  }
);

// Obtener usuario actual
app.get('/api/auth/user', (req, res) => {
  if (req.isAuthenticated()) {
    res.json({
      success: true,
      user: {
        id: req.user.id,
        username: req.user.username,
        displayName: req.user.displayName,
        email: req.user.emails?.[0]?.value || null,
        avatar: req.user.photos?.[0]?.value || null,
        profileUrl: req.user.profileUrl,
        accessToken: req.user.accessToken
      }
    });
  } else {
    res.json({ success: false, user: null });
  }
});

// Logout
app.post('/api/auth/logout', (req, res) => {
  req.logout(function(err) {
    if (err) {
      return res.status(500).json({ success: false, error: err.message });
    }
    res.json({ success: true, message: 'Logout exitoso' });
  });
});

// ============================================
// GIT OPERATIONS
// ============================================

// Verificar si Git está instalado
app.get('/api/git/check', async (req, res) => {
  try {
    const { stdout } = await execPromise('git --version');
    res.json({
      success: true,
      installed: true,
      version: stdout.trim()
    });
  } catch (error) {
    res.json({
      success: false,
      installed: false,
      message: 'Git no está instalado'
    });
  }
});

// Clonar repositorio
app.post('/api/git/clone', async (req, res) => {
  try {
    const { repoUrl, destinationPath } = req.body;
    
    if (!repoUrl || !destinationPath) {
      return res.status(400).json({ error: 'URL del repo y destino requeridos' });
    }

    console.log(`Clonando ${repoUrl} en ${destinationPath}`);
    
    const { stdout, stderr } = await execPromise(`git clone ${repoUrl} "${destinationPath}"`, {
      maxBuffer: 1024 * 1024 * 50 // 50MB buffer
    });
    
    res.json({
      success: true,
      message: 'Repositorio clonado exitosamente',
      output: stdout || stderr
    });
  } catch (error) {
    console.error('Error clonando repositorio:', error);
    res.status(500).json({
      success: false,
      error: error.message,
      stderr: error.stderr
    });
  }
});

// Git status
app.post('/api/git/status', async (req, res) => {
  try {
    const { projectPath } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    const { stdout } = await execPromise('git status --porcelain', { cwd: gitPath });
    const { stdout: branch } = await execPromise('git branch --show-current', { cwd: gitPath });
    
    res.json({
      success: true,
      branch: branch.trim(),
      changes: stdout
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Git add
app.post('/api/git/add', async (req, res) => {
  try {
    const { projectPath, files } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    const filesArg = files && files.length > 0 ? files.join(' ') : '.';
    const { stdout, stderr } = await execPromise(`git add ${filesArg}`, { cwd: gitPath });
    
    res.json({
      success: true,
      message: 'Archivos agregados al stage',
      output: stdout || stderr
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Git commit
app.post('/api/git/commit', async (req, res) => {
  try {
    const { projectPath, message } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    if (!message) {
      return res.status(400).json({ error: 'Mensaje de commit requerido' });
    }
    
    const { stdout, stderr } = await execPromise(`git commit -m "${message}"`, { cwd: gitPath });
    
    res.json({
      success: true,
      message: 'Commit creado exitosamente',
      output: stdout || stderr
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      stderr: error.stderr
    });
  }
});

// Git push
app.post('/api/git/push', async (req, res) => {
  try {
    const { projectPath, remote, branch } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    const remoteArg = remote || 'origin';
    const branchArg = branch || 'main';
    
    const { stdout, stderr } = await execPromise(`git push ${remoteArg} ${branchArg}`, {
      cwd: gitPath,
      maxBuffer: 1024 * 1024 * 50
    });
    
    res.json({
      success: true,
      message: 'Push exitoso',
      output: stdout || stderr
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      stderr: error.stderr
    });
  }
});

// Git pull
app.post('/api/git/pull', async (req, res) => {
  try {
    const { projectPath, remote, branch } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    const remoteArg = remote || 'origin';
    const branchArg = branch || 'main';
    
    const { stdout, stderr } = await execPromise(`git pull ${remoteArg} ${branchArg}`, {
      cwd: gitPath,
      maxBuffer: 1024 * 1024 * 50
    });
    
    res.json({
      success: true,
      message: 'Pull exitoso',
      output: stdout || stderr
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      stderr: error.stderr
    });
  }
});

// Git init
app.post('/api/git/init', async (req, res) => {
  try {
    const { projectPath } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    const { stdout, stderr } = await execPromise('git init', { cwd: gitPath });
    
    res.json({
      success: true,
      message: 'Repositorio Git inicializado',
      output: stdout || stderr
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Git log
app.post('/api/git/log', async (req, res) => {
  try {
    const { projectPath, limit } = req.body;
    const gitPath = projectPath || currentProjectPath;
    const limitArg = limit || 10;
    
    const { stdout } = await execPromise(
      `git log --pretty=format:"%H|%an|%ae|%ad|%s" --date=iso -n ${limitArg}`,
      { cwd: gitPath }
    );
    
    const commits = stdout.split('\n').map(line => {
      const [hash, author, email, date, message] = line.split('|');
      return { hash, author, email, date, message };
    });
    
    res.json({
      success: true,
      commits: commits
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// Git branches
app.post('/api/git/branches', async (req, res) => {
  try {
    const { projectPath } = req.body;
    const gitPath = projectPath || currentProjectPath;
    
    const { stdout } = await execPromise('git branch -a', { cwd: gitPath });
    
    const branches = stdout.split('\n')
      .map(b => b.trim())
      .filter(b => b.length > 0)
      .map(b => ({
        name: b.replace(/^\*\s+/, '').replace(/^remotes\//, ''),
        current: b.startsWith('*')
      }));
    
    res.json({
      success: true,
      branches: branches
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// ============================================
// 1. EXPLORACIÓN DE DIRECTORIOS
// ============================================

// Leer directorio y obtener estructura de archivos
app.post('/api/explore-directory', async (req, res) => {
  try {
    const { directoryPath } = req.body;
    
    if (!directoryPath) {
      return res.status(400).json({ error: 'Ruta de directorio requerida' });
    }

    // Verificar que el directorio existe
    const exists = fsSync.existsSync(directoryPath);
    if (!exists) {
      return res.status(404).json({ error: 'Directorio no encontrado' });
    }

    currentProjectPath = directoryPath;
    
    // Leer estructura de archivos recursivamente
    const fileStructure = await readDirectoryRecursive(directoryPath, directoryPath);
    
    res.json({
      success: true,
      projectPath: directoryPath,
      files: fileStructure,
      totalFiles: countFiles(fileStructure)
    });
  } catch (error) {
    console.error('Error explorando directorio:', error);
    res.status(500).json({ error: error.message });
  }
});

// Leer directorio recursivamente
async function readDirectoryRecursive(dirPath, basePath) {
  const files = [];
  const items = await fs.readdir(dirPath, { withFileTypes: true });
  
  // Ignorar estas carpetas
  const ignoredDirs = ['node_modules', '.git', 'dist', 'build', '.next', 'coverage', '.vscode'];
  
  for (const item of items) {
    const fullPath = path.join(dirPath, item.name);
    const relativePath = path.relative(basePath, fullPath);
    
    if (item.isDirectory()) {
      if (ignoredDirs.includes(item.name)) continue;
      
      const children = await readDirectoryRecursive(fullPath, basePath);
      files.push({
        id: relativePath,
        name: item.name,
        path: relativePath,
        fullPath: fullPath,
        isDirectory: true,
        children: children
      });
    } else {
      // Solo incluir archivos relevantes
      const ext = path.extname(item.name);
      const relevantExtensions = [
        '.js', '.jsx', '.ts', '.tsx', '.json', '.html', '.css', '.scss',
        '.py', '.java', '.c', '.cpp', '.h', '.cs', '.php', '.rb', '.go',
        '.md', '.txt', '.env', '.yml', '.yaml', '.xml', '.sql'
      ];
      
      if (relevantExtensions.includes(ext) || item.name === 'package.json' || item.name === 'README.md') {
        files.push({
          id: relativePath,
          name: item.name,
          path: relativePath,
          fullPath: fullPath,
          isDirectory: false,
          language: getLanguageFromExtension(ext)
        });
      }
    }
  }
  
  return files;
}

function countFiles(files) {
  let count = 0;
  for (const file of files) {
    if (file.isDirectory) {
      count += countFiles(file.children);
    } else {
      count++;
    }
  }
  return count;
}

function getLanguageFromExtension(ext) {
  const map = {
    '.js': 'JavaScript',
    '.jsx': 'JavaScript React',
    '.ts': 'TypeScript',
    '.tsx': 'TypeScript React',
    '.json': 'JSON',
    '.html': 'HTML',
    '.css': 'CSS',
    '.scss': 'SCSS',
    '.py': 'Python',
    '.java': 'Java',
    '.c': 'C',
    '.cpp': 'C++',
    '.h': 'C/C++ Header',
    '.cs': 'C#',
    '.php': 'PHP',
    '.rb': 'Ruby',
    '.go': 'Go',
    '.md': 'Markdown',
    '.txt': 'Text',
    '.yml': 'YAML',
    '.yaml': 'YAML',
    '.xml': 'XML',
    '.sql': 'SQL'
  };
  return map[ext] || 'Text';
}

// ============================================
// 2. LEER CONTENIDO DE ARCHIVOS
// ============================================

app.post('/api/read-file', async (req, res) => {
  try {
    const { filePath } = req.body;
    
    if (!filePath) {
      return res.status(400).json({ error: 'Ruta de archivo requerida' });
    }

    const fullPath = path.isAbsolute(filePath) ? filePath : path.join(currentProjectPath, filePath);
    const content = await fs.readFile(fullPath, 'utf-8');
    
    res.json({
      success: true,
      content: content,
      path: filePath
    });
  } catch (error) {
    console.error('Error leyendo archivo:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 3. ESCRIBIR/GUARDAR ARCHIVOS
// ============================================

app.post('/api/write-file', async (req, res) => {
  try {
    const { filePath, content } = req.body;
    
    if (!filePath || content === undefined) {
      return res.status(400).json({ error: 'Ruta y contenido requeridos' });
    }

    const fullPath = path.isAbsolute(filePath) ? filePath : path.join(currentProjectPath, filePath);
    await fs.writeFile(fullPath, content, 'utf-8');
    
    res.json({
      success: true,
      message: 'Archivo guardado correctamente',
      path: filePath
    });
  } catch (error) {
    console.error('Error escribiendo archivo:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 4. EJECUTAR COMANDOS EN EL SISTEMA
// ============================================

app.post('/api/execute-command', async (req, res) => {
  try {
    const { command, workingDirectory } = req.body;
    
    if (!command) {
      return res.status(400).json({ error: 'Comando requerido' });
    }

    const cwd = workingDirectory || currentProjectPath;
    
    console.log(`Ejecutando comando: ${command} en ${cwd}`);
    
    const { stdout, stderr } = await execPromise(command, {
      cwd: cwd,
      maxBuffer: 1024 * 1024 * 10 // 10MB buffer
    });
    
    res.json({
      success: true,
      stdout: stdout,
      stderr: stderr,
      command: command
    });
  } catch (error) {
    console.error('Error ejecutando comando:', error);
    res.json({
      success: false,
      error: error.message,
      stdout: error.stdout || '',
      stderr: error.stderr || '',
      command: req.body.command
    });
  }
});

// ============================================
// 5. ANÁLISIS AUTOMÁTICO DEL PROYECTO
// ============================================

app.post('/api/analyze-project', async (req, res) => {
  try {
    const { projectPath } = req.body;
    const analyzePath = projectPath || currentProjectPath;
    
    if (!analyzePath) {
      return res.status(400).json({ error: 'Ruta de proyecto requerida' });
    }

    const analysis = {
      projectType: null,
      packageManager: null,
      hasPackageJson: false,
      hasNodeModules: false,
      dependencies: {},
      devDependencies: {},
      scripts: {},
      problems: [],
      suggestions: []
    };

    // Verificar package.json
    const packageJsonPath = path.join(analyzePath, 'package.json');
    if (fsSync.existsSync(packageJsonPath)) {
      analysis.hasPackageJson = true;
      const packageJson = JSON.parse(await fs.readFile(packageJsonPath, 'utf-8'));
      
      analysis.dependencies = packageJson.dependencies || {};
      analysis.devDependencies = packageJson.devDependencies || {};
      analysis.scripts = packageJson.scripts || {};
      
      // Detectar tipo de proyecto
      if (packageJson.dependencies?.react || packageJson.devDependencies?.react) {
        analysis.projectType = 'React';
      } else if (packageJson.dependencies?.vue || packageJson.devDependencies?.vue) {
        analysis.projectType = 'Vue';
      } else if (packageJson.dependencies?.next || packageJson.devDependencies?.next) {
        analysis.projectType = 'Next.js';
      } else if (packageJson.dependencies?.express) {
        analysis.projectType = 'Express/Node.js';
      }
    } else {
      analysis.problems.push({
        type: 'missing-package-json',
        severity: 'warning',
        message: 'No se encontró package.json'
      });
    }

    // Verificar node_modules
    const nodeModulesPath = path.join(analyzePath, 'node_modules');
    analysis.hasNodeModules = fsSync.existsSync(nodeModulesPath);
    
    if (!analysis.hasNodeModules && analysis.hasPackageJson) {
      analysis.problems.push({
        type: 'missing-node-modules',
        severity: 'error',
        message: 'Faltan dependencias (node_modules)',
        fix: 'npm install'
      });
      analysis.suggestions.push({
        action: 'install-dependencies',
        command: 'npm install',
        description: 'Instalar dependencias del proyecto'
      });
    }

    // Detectar package manager
    if (fsSync.existsSync(path.join(analyzePath, 'package-lock.json'))) {
      analysis.packageManager = 'npm';
    } else if (fsSync.existsSync(path.join(analyzePath, 'yarn.lock'))) {
      analysis.packageManager = 'yarn';
    } else if (fsSync.existsSync(path.join(analyzePath, 'pnpm-lock.yaml'))) {
      analysis.packageManager = 'pnpm';
    }

    // Verificar archivos comunes
    const commonFiles = ['.gitignore', 'README.md', '.env.example'];
    for (const file of commonFiles) {
      if (!fsSync.existsSync(path.join(analyzePath, file))) {
        analysis.suggestions.push({
          action: 'create-file',
          file: file,
          description: `Crear archivo ${file}`
        });
      }
    }

    res.json({
      success: true,
      analysis: analysis
    });
  } catch (error) {
    console.error('Error analizando proyecto:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 6. AUTO-FIX DE PROBLEMAS
// ============================================

app.post('/api/auto-fix', async (req, res) => {
  try {
    const { problems, projectPath } = req.body;
    const fixPath = projectPath || currentProjectPath;
    
    const results = [];
    
    for (const problem of problems) {
      if (problem.type === 'missing-node-modules' && problem.fix) {
        try {
          const { stdout, stderr } = await execPromise(problem.fix, {
            cwd: fixPath,
            maxBuffer: 1024 * 1024 * 10
          });
          
          results.push({
            problem: problem.type,
            success: true,
            message: 'Dependencias instaladas correctamente',
            output: stdout
          });
        } catch (error) {
          results.push({
            problem: problem.type,
            success: false,
            message: 'Error instalando dependencias',
            error: error.message
          });
        }
      }
    }
    
    res.json({
      success: true,
      results: results
    });
  } catch (error) {
    console.error('Error en auto-fix:', error);
    res.status(500).json({ error: error.message });
  }
});

// ============================================
// 7. BÚSQUEDA EN ARCHIVOS
// ============================================

app.post('/api/search-in-files', async (req, res) => {
  try {
    const { searchTerm, projectPath } = req.body;
    const searchPath = projectPath || currentProjectPath;
    
    if (!searchTerm) {
      return res.status(400).json({ error: 'Término de búsqueda requerido' });
    }

    const results = await searchInFilesRecursive(searchPath, searchTerm);
    
    res.json({
      success: true,
      results: results,
      totalMatches: results.length
    });
  } catch (error) {
    console.error('Error buscando en archivos:', error);
    res.status(500).json({ error: error.message });
  }
});

async function searchInFilesRecursive(dirPath, searchTerm) {
  const results = [];
  const items = await fs.readdir(dirPath, { withFileTypes: true });
  
  const ignoredDirs = ['node_modules', '.git', 'dist', 'build'];
  
  for (const item of items) {
    const fullPath = path.join(dirPath, item.name);
    
    if (item.isDirectory()) {
      if (ignoredDirs.includes(item.name)) continue;
      const subResults = await searchInFilesRecursive(fullPath, searchTerm);
      results.push(...subResults);
    } else {
      try {
        const content = await fs.readFile(fullPath, 'utf-8');
        if (content.includes(searchTerm)) {
          const lines = content.split('\n');
          const matches = [];
          
          lines.forEach((line, index) => {
            if (line.includes(searchTerm)) {
              matches.push({
                line: index + 1,
                content: line.trim()
              });
            }
          });
          
          if (matches.length > 0) {
            results.push({
              file: fullPath,
              matches: matches
            });
          }
        }
      } catch (error) {
        // Ignorar archivos que no se pueden leer
      }
    }
  }
  
  return results;
}

// ============================================
// INICIAR SERVIDOR
// ============================================

app.listen(PORT, () => {
  console.log(`🚀 Servidor backend corriendo en http://localhost:${PORT}`);
  console.log(`📁 Listo para explorar proyectos en tu sistema`);
});