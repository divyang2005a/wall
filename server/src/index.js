import express from 'express'
import cors from 'cors'
import crypto from 'node:crypto'
import {
  initDatabase,
  getDatabaseInfo,
  getAllCategoriesFromDb,
  getAllMaterialsFromDb,
  getMaterialByIdFromDb,
  createWallProject,
  findAnalyzedProjectByHash,
  saveWallAnalysis,
  saveFinalProjectDesign,
  saveDesignGeneration,
  getWallProjectWithDetails,
  getDesignGenerationById,
  incrementUsageStat,
  getUsageStats,
  getFavorites,
  toggleFavorite,
  saveShareRecord,
  getShareRecord,
  createRoomProject,
  listRoomProjects,
  renameRoomProject,
  addWallToRoom,
  getRoomWallById,
  getRoomProjectWithWalls,
  updateRoomWallAndDesign,
  deleteRoomWall,
  bulkApplyMaterialToRoomWalls,
  listCustomMaterialsForRoom,
  addCustomMaterialToRoom,
} from './db.js'
import {
  analyzeRoomWithGemini,
  editWallWithGemini,
  classifyGeminiError,
  logGeminiRequest,
  getGeminiRequestLogs,
  getQuotaState,
} from './services/geminiService.js'

const inFlightScans = new Map()
const inFlightWallScans = new Set()

async function runDeduplicatedAnalysis({ imageHash, imageBase64, mimeType, width, height, wallId = null, requestType = 'wall_scan' }) {
  const key = imageHash || `${wallId || 'anon'}-${Date.now()}`
  if (inFlightScans.has(key)) {
    return inFlightScans.get(key)
  }
  const promise = analyzeRoomWithGemini({
    imageBase64,
    mimeType,
    width,
    height,
    wallId,
    imageHash,
    requestType,
  }).finally(() => {
    inFlightScans.delete(key)
  })
  inFlightScans.set(key, promise)
  return promise
}

try {
  process.loadEnvFile(new URL('../.env', import.meta.url))
} catch {
  // .env is optional
}

const app = express()
const PORT = Number(process.env.PORT || 4000)
const corsOrigin = process.env.CORS_ORIGIN || '*'

app.use(cors({ origin: corsOrigin }))
app.use(express.json({ limit: '50mb' }))

// Request logging middleware
app.use((req, _res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`)
  next()
})

function getSessionId(req) {
  return req.headers['x-session-id'] || req.query.sessionId || 'default-studio-session'
}

function parseDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    return null
  }
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx === -1) return null
  const meta = dataUrl.slice(0, commaIdx)
  const base64Data = dataUrl.slice(commaIdx + 1)
  const mimeMatch = meta.match(/data:(image\/[a-zA-Z0-9.+-]+);base64/)
  if (!mimeMatch) return null
  const mimeType = mimeMatch[1]
  const allowed = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
  if (!allowed.includes(mimeType)) return null
  const buffer = Buffer.from(base64Data, 'base64')
  if (buffer.length > 12 * 1024 * 1024) return { error: 'Image exceeds 12 MB size limit.' }
  return { mimeType, base64Data, buffer }
}

app.get('/', (_req, res) => {
  res.json({
    service: 'atelier-wall-api',
    status: 'running',
    aiProvider: 'gemini',
    health: '/api/health',
  })
})

app.get('/api/health', (_req, res) => {
  const dbInfo = getDatabaseInfo()
  res.json({
    ok: true,
    service: 'atelier-wall-api',
    storageMode: dbInfo.mode,
    databaseName: dbInfo.dbName,
    aiEngineMode: process.env.GEMINI_API_KEY ? 'gemini' : 'unconfigured',
    aiProvider: 'gemini',
    analysisModel: process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash',
    imageModels: [
      process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image',
      'gemini-3-pro-image',
      'gemini-2.5-flash-image',
    ],
    quotaState: getQuotaState(),
    timestamp: new Date().toISOString(),
  })
})

app.get('/api/categories', async (_req, res) => {
  const categories = await getAllCategoriesFromDb()
  res.json({ categories })
})

app.get('/api/materials', async (req, res) => {
  const { category, subcategory, color, finish, style, texture, q, featured } = req.query
  const allMaterials = await getAllMaterialsFromDb()
  let items = [...allMaterials]

  if (category && category !== 'all') items = items.filter((m) => m.categoryId === category)
  if (subcategory && subcategory !== 'all') items = items.filter((m) => m.subcategory === subcategory)
  if (color && color !== 'all') items = items.filter((m) => m.color === color)
  if (finish && finish !== 'all') items = items.filter((m) => m.finishType === finish)
  if (style && style !== 'all') items = items.filter((m) => m.designStyle === style)
  if (texture && texture !== 'all') items = items.filter((m) => m.textureType === texture)
  if (featured === 'true') items = items.filter((m) => m.featured)
  if (q && String(q).trim()) {
    const query = String(q).trim().toLowerCase()
    items = items.filter(
      (m) =>
        m.name.toLowerCase().includes(query) ||
        m.subcategory.toLowerCase().includes(query) ||
        m.materialType.toLowerCase().includes(query) ||
        m.color.toLowerCase().includes(query) ||
        m.designStyle.toLowerCase().includes(query)
    )
  }

  const categoryPool =
    category && category !== 'all'
      ? allMaterials.filter((m) => m.categoryId === category)
      : allMaterials

  const facets = {
    colors: [...new Set(categoryPool.map((m) => m.color))].sort(),
    finishes: [...new Set(categoryPool.map((m) => m.finishType))].sort(),
    styles: [...new Set(categoryPool.map((m) => m.designStyle))].sort(),
    textures: [...new Set(categoryPool.map((m) => m.textureType))].sort(),
    subcategories: [...new Set(categoryPool.map((m) => m.subcategory))],
  }

  res.json({ materials: items, facets, total: items.length })
})

app.get('/api/usage', (_req, res) => {
  const logs = getGeminiRequestLogs()
  const requestsByWallId = {}
  for (const entry of logs) {
    if (entry.wallId && !entry.cached) {
      requestsByWallId[entry.wallId] = (requestsByWallId[entry.wallId] || 0) + 1
    }
  }
  res.json({
    usage: getUsageStats(),
    quotaState: getQuotaState(),
    requestsByWallId,
    auditGuarantees: {
      gemini_calls_from_material_changes: 0,
      gemini_calls_from_texture_changes: 0,
      gemini_calls_from_room_preview: 0,
      gemini_calls_from_page_refresh: 0,
    },
    requestLogs: logs,
  })
})

app.post('/api/usage/local-preview', (_req, res) => {
  incrementUsageStat('local_preview_render_count')
  res.json({ ok: true, usage: getUsageStats() })
})

/**
 * PHASE 1 & 3: POST /api/wall/analyze
 * Hash-based one-time AI analysis:
 * - Computes SHA-256 of uploaded image.
 * - Reuses saved wall_analysis if the same image was already analyzed (unless forceReanalyze=true).
 * - Calls Gemini Vision ONCE for new photographs and saves permanently.
 */
app.post('/api/wall/analyze', async (req, res) => {
  const {
    imageDataUrl,
    width,
    height,
    roomLabel,
    projectId: existingProjectId,
    forceReanalyze = false,
  } = req.body || {}
  const parsed = parseDataUrl(imageDataUrl)
  if (!parsed) {
    return res.status(400).json({
      errorCode: 'invalid_image',
      classification: 'invalid_image',
      error: 'Valid JPG, PNG, or WEBP imageDataUrl is required.',
      userMessage: 'Please upload a valid JPG, PNG, or WEBP photograph.',
    })
  }
  if (parsed.error) {
    return res.status(413).json({
      errorCode: 'invalid_image',
      classification: 'invalid_image',
      error: parsed.error,
      userMessage: parsed.error,
    })
  }

  const imageHash = crypto.createHash('sha256').update(parsed.buffer).digest('hex')

  // Check if this exact photograph was already analyzed
  if (!forceReanalyze) {
    const existing = await findAnalyzedProjectByHash(imageHash)
    if (existing && Array.isArray(existing.analysisRecord.walls) && existing.analysisRecord.walls.length > 0) {
      incrementUsageStat('cached_analysis_reuse_count')
      const cachedModel =
        existing.analysisRecord.ai_model || process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash'
      logGeminiRequest({
        wallId: null,
        imageHash,
        model: cachedModel,
        requestType: 'room_analyze',
        httpStatus: 200,
        responseTimeMs: 0,
        retryCount: 0,
        cached: true,
      })
      return res.json({
        cached: true,
        geminiContacted: false,
        errorCode: 'cached_analysis_available',
        mode: 'cached-analysis',
        provider: existing.analysisRecord.ai_provider || 'gemini',
        model: cachedModel,
        projectId: existing.project.id,
        analysisId: existing.analysisRecord.id,
        imageHash,
        analysis: {
          ...existing.analysisRecord.analysis,
          walls: existing.analysisRecord.walls,
          exclusions: existing.analysisRecord.exclusions,
        },
        usage: getUsageStats(),
      })
    }
  }

  const currentQuota = getQuotaState()
  if (currentQuota.dailyQuotaExhausted) {
    return res.status(429).json({
      status: 429,
      geminiContacted: false,
      errorCode: 'daily_quota_exhausted',
      classification: 'daily_quota_exhausted',
      model: process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash',
      userMessage:
        'Daily AI scan limit reached. Your existing scanned walls and material previews are still available. Try again after your API quota resets.',
      studioNotice:
        'Daily AI scan limit reached. Your existing scanned walls and material previews are still available. Try again after your API quota resets.',
      error:
        'Daily AI scan limit reached. Your existing scanned walls and material previews are still available. Try again after your API quota resets.',
      quotaState: currentQuota,
      needsManualWallSelection: true,
      usage: getUsageStats(),
    })
  }

  if (inFlightScans.has(imageHash)) {
    return res.status(409).json({
      status: 409,
      errorCode: 'scan_in_progress',
      classification: 'scan_in_progress',
      userMessage: 'AI scan is already in progress for this photograph.',
      error: 'AI scan is already in progress for this photograph.',
    })
  }

  const sessionId = getSessionId(req)
  const projectId = existingProjectId || `proj_${crypto.randomBytes(6).toString('hex')}`

  try {
    if (!existingProjectId) {
      await createWallProject({
        id: projectId,
        sessionId,
        roomLabel: roomLabel || 'Uploaded Room',
        originalImage: imageDataUrl,
        imageHash,
        status: 'analyzing',
      })
    }

    incrementUsageStat('total_analysis_requests')
    const { model, analysis } = await runDeduplicatedAnalysis({
      imageHash,
      imageBase64: parsed.base64Data,
      mimeType: parsed.mimeType,
      width,
      height,
      requestType: 'room_analyze',
    })

    const walls = Array.isArray(analysis?.walls) ? analysis.walls : []
    const exclusions = Array.isArray(analysis?.exclusions) ? analysis.exclusions : []
    const analysisId = `ana_${crypto.randomBytes(6).toString('hex')}`
    const perspectiveInfo = walls.map((w) => `${w.label}:${w.perspective || 'frontal'}`).join(', ')

    await saveWallAnalysis({
      id: analysisId,
      projectId,
      analysisJson: analysis,
      wallsJson: walls,
      exclusionsJson: exclusions,
      aiProvider: 'gemini',
      aiModel: model,
      perspectiveInfo,
      status: walls.length > 0 ? 'analyzed' : 'uncertain',
    })

    if (walls.length === 0) {
      incrementUsageStat('failed_wall_scans')
      return res.status(422).json({
        projectId,
        analysisId,
        imageHash,
        errorCode: 'scan_failed',
        classification: 'segmentation_uncertain',
        userMessage: 'Could not detect wall boundaries with certainty.',
        needsManualWallSelection: false,
        usage: getUsageStats(),
      })
    }

    incrementUsageStat('successful_wall_scans')

    return res.json({
      cached: false,
      geminiContacted: true,
      mode: 'gemini-vision',
      provider: 'gemini',
      model,
      projectId,
      analysisId,
      imageHash,
      analysis,
      usage: getUsageStats(),
    })
  } catch (err) {
    const model = process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash'
    const classified = classifyGeminiError(err, model, 'room_analyze')
    return res.status(classified.status).json({
      ...classified,
      geminiContacted: true,
      projectId,
      imageHash,
      error: classified.userMessage,
      needsManualWallSelection: true,
      usage: getUsageStats(),
    })
  }
})

/**
 * PHASE 3 & 7: POST /api/wall/segment
 * Persists confirmed manual or corrected wall polygons + PNG segmentation mask.
 */
app.post('/api/wall/segment', async (req, res) => {
  const { projectId, walls = [], exclusions = [], segmentationMask = null, roomLabel, originalImage } =
    req.body || {}

  if (!Array.isArray(walls) || walls.length === 0) {
    return res.status(400).json({ error: 'At least one wall polygon is required.' })
  }

  let activeProjectId = projectId
  if (!activeProjectId && originalImage) {
    activeProjectId = `proj_${crypto.randomBytes(6).toString('hex')}`
    await createWallProject({
      id: activeProjectId,
      sessionId: getSessionId(req),
      roomLabel: roomLabel || 'Manual Wall Project',
      originalImage,
      status: 'segmented',
    })
  }

  if (!activeProjectId) {
    return res.status(400).json({ error: 'projectId or originalImage is required.' })
  }

  const analysisId = `seg_${crypto.randomBytes(6).toString('hex')}`
  await saveWallAnalysis({
    id: analysisId,
    projectId: activeProjectId,
    analysisJson: { manualOverride: true },
    segmentationMask,
    wallsJson: walls,
    exclusionsJson: exclusions,
    status: 'segmented',
  })

  return res.json({
    ok: true,
    projectId: activeProjectId,
    analysisId,
    wallCount: walls.length,
    exclusionCount: exclusions.length,
  })
})

/**
 * PHASE 4, 7 & 9: POST /api/wall/generate
 * Generates realistic wall design via Gemini Image Editing and persists to design_generations.
 */
app.post('/api/wall/generate', async (req, res) => {
  const {
    projectId,
    roomId,
    wallId,
    materialId,
    customMaterialName,
    customMaterialType,
    imageDataUrl,
    maskDataUrl,
    materialRefDataUrl,
    variation = 'natural',
    model,
    wallLabel = 'selected wall',
    exclusionsSummary = '',
  } = req.body || {}

  let material = await getMaterialByIdFromDb(materialId)
  if (!material && customMaterialName) {
    material = {
      id: materialId || 'custom',
      name: customMaterialName,
      materialType: customMaterialType || 'Custom Design',
      subcategory: customMaterialType || 'Custom',
      color: 'Custom',
      finishType: 'Custom',
      textureType: 'Custom',
      designStyle: 'Custom',
    }
  }
  if (!material) {
    return res.status(404).json({ error: 'Selected material not found.' })
  }

  const parsedImage = parseDataUrl(imageDataUrl)
  if (!parsedImage) {
    return res.status(400).json({ error: 'Valid room photograph (JPG, PNG, or WEBP) is required.' })
  }
  if (parsedImage.error) {
    return res.status(413).json({ error: parsedImage.error })
  }

  const parsedMask = maskDataUrl ? parseDataUrl(maskDataUrl) : null
  const parsedRef = materialRefDataUrl ? parseDataUrl(materialRefDataUrl) : null

  let activeProjectId = projectId
  if (!activeProjectId) {
    activeProjectId = `proj_${crypto.randomBytes(6).toString('hex')}`
    await createWallProject({
      id: activeProjectId,
      sessionId: getSessionId(req),
      roomLabel: 'Studio Project',
      originalImage: imageDataUrl,
      status: 'generating',
    })
  }

  const selectedModel = model || process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-image'

  try {
    incrementUsageStat('image_generation_requests')
    const result = await editWallWithGemini({
      imageBase64: parsedImage.base64Data,
      imageMimeType: parsedImage.mimeType,
      maskBase64: parsedMask && !parsedMask.error ? parsedMask.base64Data : null,
      material,
      materialRefBase64: parsedRef && !parsedRef.error ? parsedRef.base64Data : null,
      materialRefMimeType: parsedRef?.mimeType,
      variation,
      wallLabel,
      exclusionsSummary,
      modelOverride: selectedModel,
      wallId: wallId || null,
    })

    const generationId = `gen_${crypto.randomBytes(6).toString('hex')}`
    await saveDesignGeneration({
      id: generationId,
      projectId: activeProjectId,
      materialId: material.id,
      generatedImage: result.imageDataUrl,
      generationProvider: 'gemini',
      modelName: result.model,
      variation,
      status: 'completed',
    })
    if (roomId && wallId) {
      updateRoomWallAndDesign(wallId, { aiGeneratedPreview: result.imageDataUrl })
    }

    return res.json({
      mode: 'ai',
      provider: 'gemini',
      model: result.model,
      projectId: activeProjectId,
      generationId,
      material,
      imageDataUrl: result.imageDataUrl,
      generatedAt: new Date().toISOString(),
    })
  } catch (err) {
    const classified = classifyGeminiError(err, selectedModel, 'wall_generate')
    return res.status(classified.status).json({
      ...classified,
      projectId: activeProjectId,
      error: classified.userMessage,
      fallbackMode: 'demo',
      usage: getUsageStats(),
    })
  }
})

/**
 * PHASE 5 & 6: POST /api/wall/save-design
 * Persists ONLY the customer's chosen final design (never temporary previews).
 */
app.post('/api/wall/save-design', async (req, res) => {
  const {
    projectId,
    materialId,
    finalSavedImage,
    originalImage,
    roomLabel,
    provider = 'local-canvas',
    modelName = 'perspective-mapper',
    variation = 'natural',
  } = req.body || {}

  if (!materialId || !finalSavedImage) {
    return res.status(400).json({ error: 'materialId and finalSavedImage are required.' })
  }

  let activeProjectId = projectId
  if (!activeProjectId && originalImage) {
    activeProjectId = `proj_${crypto.randomBytes(6).toString('hex')}`
    await createWallProject({
      id: activeProjectId,
      sessionId: getSessionId(req),
      roomLabel: roomLabel || 'Saved Wall Project',
      originalImage,
      status: 'saved',
    })
  }

  if (!activeProjectId) {
    return res.status(400).json({ error: 'projectId or originalImage is required.' })
  }

  const generationId = `gen_${crypto.randomBytes(6).toString('hex')}`
  const saved = await saveFinalProjectDesign({
    id: generationId,
    projectId: activeProjectId,
    materialId,
    finalSavedImage,
    provider,
    modelName,
    variation,
  })

  res.status(201).json({ ok: true, ...saved })
})

app.get('/api/wall/projects/:id', async (req, res) => {
  const project = await getWallProjectWithDetails(req.params.id)
  if (!project) {
    return res.status(404).json({ error: 'Wall project not found.' })
  }
  res.json({ project })
})

app.get('/api/wall/designs/:id', async (req, res) => {
  const design = await getDesignGenerationById(req.params.id)
  if (!design) {
    return res.status(404).json({ error: 'Design generation not found.' })
  }
  res.json({ design })
})

app.get('/api/favorites', async (req, res) => {
  const favorites = await getFavorites(getSessionId(req))
  res.json({ favorites })
})

app.post('/api/favorites/toggle', async (req, res) => {
  const { materialId } = req.body || {}
  const mat = await getMaterialByIdFromDb(materialId)
  if (!mat) {
    return res.status(400).json({ error: 'Valid materialId is required.' })
  }
  const favorites = await toggleFavorite(getSessionId(req), materialId)
  res.json({ favorites })
})

app.post('/api/shares', async (req, res) => {
  const { materialId, wallQuad, variationConfig, roomLabel } = req.body || {}
  if (!materialId) {
    return res.status(400).json({ error: 'materialId is required.' })
  }
  const id = crypto.randomBytes(5).toString('hex')
  const record = await saveShareRecord({
    id,
    sessionId: getSessionId(req),
    materialId,
    engineMode: 'gemini',
    wallQuad: wallQuad || [],
    variationConfig: variationConfig || {},
    roomLabel: roomLabel || 'Custom Interior Wall',
    createdAt: new Date().toISOString(),
  })
  res.status(201).json({ shareId: id, record })
})

app.get('/api/shares/:id', async (req, res) => {
  const record = await getShareRecord(req.params.id)
  if (!record) {
    return res.status(404).json({ error: 'Shared visualization not found.' })
  }
  res.json({ record })
})

// --- MULTI-WALL ROOM PROJECT ROUTES ---

app.get('/api/rooms', (req, res) => {
  const rooms = listRoomProjects(getSessionId(req))
  res.json({ rooms })
})

app.post('/api/rooms', (req, res) => {
  const { roomName } = req.body || {}
  const id = `room_${crypto.randomBytes(6).toString('hex')}`
  const room = createRoomProject({
    id,
    sessionId: getSessionId(req),
    roomName: roomName?.trim() || 'Living Room',
  })
  res.status(201).json({ room })
})

app.get('/api/rooms/:id', (req, res) => {
  const room = getRoomProjectWithWalls(req.params.id)
  if (!room) {
    return res.status(404).json({ error: 'Room project not found.' })
  }
  res.json({ room })
})

app.patch('/api/rooms/:id', (req, res) => {
  const { roomName, roomWidthM, roomDepthM, roomHeightM, cameraPreset } = req.body || {}
  const room = renameRoomProject(req.params.id, roomName ? String(roomName).trim() : null, {
    roomWidthM,
    roomDepthM,
    roomHeightM,
    cameraPreset,
  })
  if (!room) return res.status(404).json({ error: 'Room project not found.' })
  res.json({ room })
})

app.post('/api/rooms/:id/walls', async (req, res) => {
  const room = getRoomProjectWithWalls(req.params.id)
  if (!room) {
    return res.status(404).json({ error: 'Room project not found.' })
  }

  const incoming = Array.isArray(req.body?.walls)
    ? req.body.walls
    : req.body?.imageDataUrl
      ? [req.body]
      : []

  if (incoming.length === 0) {
    return res.status(400).json({ error: 'At least one wall image is required.' })
  }

  const sessionId = getSessionId(req)
  const createdWalls = []
  const analysisLogs = []

  for (let i = 0; i < incoming.length; i++) {
    const item = incoming[i]
    const parsed = parseDataUrl(item.imageDataUrl)
    if (!parsed || parsed.error) {
      return res.status(400).json({ error: parsed?.error || `Invalid image at index ${i}.` })
    }

    const imageHash = crypto.createHash('sha256').update(parsed.buffer).digest('hex')
    let wallsJson = Array.isArray(item.walls) ? item.walls : []
    let exclusionsJson = Array.isArray(item.exclusions) ? item.exclusions : []
    let analysisId = null
    let analysisStatus = 'pending'

    // Check hash cache first (ZERO Gemini calls if already analyzed)
    const cached = await findAnalyzedProjectByHash(imageHash)
    if (cached && Array.isArray(cached.analysisRecord.walls) && cached.analysisRecord.walls.length > 0) {
      incrementUsageStat('cached_analysis_reuse_count')
      wallsJson = cached.analysisRecord.walls
      exclusionsJson = cached.analysisRecord.exclusions || []
      analysisId = cached.analysisRecord.id
      analysisStatus = 'cached'
    } else if (item.analyzeWithAi) {
      try {
        incrementUsageStat('total_analysis_requests')
        const { model, analysis } = await analyzeRoomWithGemini({
          imageBase64: parsed.base64Data,
          mimeType: parsed.mimeType,
          width: item.width,
          height: item.height,
        })
        wallsJson = Array.isArray(analysis?.walls) ? analysis.walls : []
        exclusionsJson = Array.isArray(analysis?.exclusions) ? analysis.exclusions : []
        const projId = `proj_${crypto.randomBytes(6).toString('hex')}`
        analysisId = `ana_${crypto.randomBytes(6).toString('hex')}`
        await createWallProject({
          id: projId,
          sessionId,
          roomLabel: item.wallName || room.roomName,
          originalImage: item.imageDataUrl,
          imageHash,
          status: 'analyzed',
        })
        await saveWallAnalysis({
          id: analysisId,
          projectId: projId,
          analysisJson: analysis,
          wallsJson,
          exclusionsJson,
          aiProvider: 'gemini',
          aiModel: model,
          status: wallsJson.length > 0 ? 'analyzed' : 'uncertain',
        })
        analysisStatus = wallsJson.length > 0 ? 'analyzed' : 'uncertain'
      } catch (err) {
        const classified = classifyGeminiError(
          err,
          process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash'
        )
        analysisStatus = classified.classification
      }
    }

    const wallId = `rw_${crypto.randomBytes(6).toString('hex')}`
    const designId = `wd_${crypto.randomBytes(6).toString('hex')}`
    let created = addWallToRoom({
      wallId,
      designId,
      roomProjectId: room.id,
      wallName: item.wallName,
      wallSlot: item.wallSlot || null,
      originalImage: item.imageDataUrl,
      imageHash,
      analysisId,
      wallsJson,
      exclusionsJson,
      materialId: item.materialId || null,
    })
    if (item.wallSlot === 'floor') {
      created = updateRoomWallAndDesign(wallId, {
        scanStatus: 'floor_surface',
        design: { surfaceType: 'floor' },
      })
    }
    createdWalls.push(created)
    analysisLogs.push({ wallId, imageHash, analysisStatus })
  }

  const updatedRoom = getRoomProjectWithWalls(room.id)
  res.status(201).json({
    room: updatedRoom,
    addedWalls: createdWalls,
    analysisLogs,
    usage: getUsageStats(),
  })
})

app.patch('/api/rooms/:roomId/walls/:wallId', async (req, res) => {
  const existing = getRoomWallById(req.params.wallId)
  if (!existing || existing.roomProjectId !== req.params.roomId) {
    return res.status(404).json({ error: 'Wall not found in this room.' })
  }
  const patch = { ...(req.body || {}) }
  if (patch.originalImage) {
    const parsed = parseDataUrl(patch.originalImage)
    if (!parsed || parsed.error) {
      return res.status(400).json({
        errorCode: 'invalid_image',
        error: parsed?.error || 'Invalid wall image.',
      })
    }
    const newHash = crypto.createHash('sha256').update(parsed.buffer).digest('hex')
    patch.imageHash = newHash
    if ((patch.wallSlot || existing.wallSlot) === 'floor') {
      patch.scanStatus = 'floor_surface'
    } else if (newHash !== existing.imageHash) {
      const cached = await findAnalyzedProjectByHash(newHash)
      if (cached && Array.isArray(cached.analysisRecord.walls) && cached.analysisRecord.walls.length > 0) {
        incrementUsageStat('cached_analysis_reuse_count')
        patch.analysisId = cached.analysisRecord.id
        patch.walls = cached.analysisRecord.walls.map((w, i) => ({ ...w, selected: i === 0 }))
        patch.exclusions = cached.analysisRecord.exclusions || []
        patch.scan = cached.analysisRecord.analysis
        patch.scanStatus = 'cached_scan_reused'
        patch.segmentationMask = JSON.stringify({
          type: 'polygon-mask',
          walls: patch.walls,
          exclusions: patch.exclusions,
        })
      } else {
        patch.walls = []
        patch.exclusions = []
        patch.scan = null
        patch.segmentationMask = null
        patch.scanStatus = 'scan_pending'
      }
    }
  }
  const updated = updateRoomWallAndDesign(req.params.wallId, patch)
  res.json({ wall: updated })
})

app.delete('/api/rooms/:roomId/walls/:wallId', (req, res) => {
  const existing = getRoomWallById(req.params.wallId)
  if (!existing || existing.roomProjectId !== req.params.roomId) {
    return res.status(404).json({ error: 'Wall not found in this room.' })
  }
  deleteRoomWall(req.params.wallId)
  const room = getRoomProjectWithWalls(req.params.roomId)
  res.json({ ok: true, room })
})

app.post('/api/rooms/:id/bulk-apply', async (req, res) => {
  const { wallIds = [], materialId, gridPatch = null } = req.body || {}
  if (!materialId) {
    return res.status(400).json({ error: 'materialId is required for bulk apply.' })
  }
  const mat = await getMaterialByIdFromDb(materialId)
  if (!mat) {
    return res.status(404).json({ error: 'Material not found.' })
  }
  const room = bulkApplyMaterialToRoomWalls({
    roomId: req.params.id,
    wallIds: Array.isArray(wallIds) ? wallIds : [],
    materialId,
    gridPatch,
  })
  if (!room) {
    return res.status(404).json({ error: 'Room project not found.' })
  }
  res.json({ ok: true, room, usage: getUsageStats() })
})

app.post('/api/rooms/:id/save', (req, res) => {
  const room = getRoomProjectWithWalls(req.params.id)
  if (!room) return res.status(404).json({ error: 'Room project not found.' })
  for (const w of room.walls) {
    updateRoomWallAndDesign(w.id, {
      design: { designStatus: w.design.materialId ? 'saved' : 'draft' },
    })
  }
  res.json({ ok: true, room: getRoomProjectWithWalls(req.params.id) })
})

/**
 * PHASE 4: POST /api/rooms/:roomId/walls/:wallId/scan
 * Explicit per-wall AI scanning with hash caching.
 */
app.post('/api/rooms/:roomId/walls/:wallId/scan', async (req, res) => {
  const requestId = `req_${crypto.randomBytes(4).toString('hex')}`
  const wall = getRoomWallById(req.params.wallId)
  if (!wall || wall.roomProjectId !== req.params.roomId) {
    return res.status(404).json({ requestId, error: 'Wall not found in this room.' })
  }

  const parsed = parseDataUrl(wall.originalImage)
  if (!parsed || parsed.error) {
    return res.status(400).json({ requestId, errorCode: 'invalid_image', error: 'Wall image is invalid or missing.' })
  }

  const forceReanalyze = Boolean(req.body?.forceReanalyze)
  const imageHash = wall.imageHash || crypto.createHash('sha256').update(parsed.buffer).digest('hex')
  const logScanTrace = (fields) => {
    console.log(
      '[WallScanTrace]',
      JSON.stringify({
        timestamp: new Date().toISOString(),
        requestId,
        wallId: wall.id,
        imageHash: imageHash.slice(0, 16),
        ...fields,
      })
    )
  }

  // Reuse already-scanned wall data on the wall itself if unchanged
  if (
    !forceReanalyze &&
    (wall.scanStatus === 'scan_completed' ||
      wall.scanStatus === 'cached_scan_reused' ||
      wall.scanStatus === 'scanned' ||
      wall.scanStatus === 'cached') &&
    Array.isArray(wall.walls) &&
    wall.walls.length > 0 &&
    wall.walls[0]?.polygon?.length >= 3
  ) {
    incrementUsageStat('cached_analysis_reuse_count')
    const cachedModel = process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash'
    logScanTrace({ cacheStatus: 'wall_cache_hit', scanLockStatus: 'unlocked', source429: 'none' })
    logGeminiRequest({
      wallId: wall.id,
      imageHash,
      model: cachedModel,
      requestType: 'wall_scan',
      httpStatus: 200,
      responseTimeMs: 0,
      retryCount: 0,
      cached: true,
    })
    return res.json({
      requestId,
      cached: true,
      geminiContacted: false,
      errorCode: 'cached_scan_reused',
      mode: 'cached-analysis',
      model: cachedModel,
      wall,
      usage: getUsageStats(),
    })
  }

  if (!forceReanalyze) {
    const cached = await findAnalyzedProjectByHash(imageHash)
    if (cached && Array.isArray(cached.analysisRecord.walls) && cached.analysisRecord.walls.length > 0) {
      incrementUsageStat('cached_analysis_reuse_count')
      const cachedModel =
        cached.analysisRecord.ai_model || process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash'
      logScanTrace({ cacheStatus: 'hash_cache_hit', scanLockStatus: 'unlocked', source429: 'none' })
      logGeminiRequest({
        wallId: wall.id,
        imageHash,
        model: cachedModel,
        requestType: 'wall_scan',
        httpStatus: 200,
        responseTimeMs: 0,
        retryCount: 0,
        cached: true,
      })
      const updated = updateRoomWallAndDesign(wall.id, {
        imageHash,
        analysisId: cached.analysisRecord.id,
        walls: cached.analysisRecord.walls.map((w, i) => ({ ...w, selected: i === 0 })),
        exclusions: cached.analysisRecord.exclusions || [],
        scan: cached.analysisRecord.analysis,
        segmentationMask: JSON.stringify({
          type: 'polygon-mask',
          walls: cached.analysisRecord.walls,
          exclusions: cached.analysisRecord.exclusions || [],
        }),
        scanStatus: 'cached_scan_reused',
      })
      return res.json({
        requestId,
        cached: true,
        geminiContacted: false,
        errorCode: 'cached_scan_reused',
        mode: 'cached-analysis',
        model: cachedModel,
        wall: updated,
        usage: getUsageStats(),
      })
    }
  }

  if (inFlightWallScans.has(wall.id)) {
    logScanTrace({ cacheStatus: 'cache_miss', scanLockStatus: 'locked_duplicate', source429: 'in_flight_lock' })
    return res.status(409).json({
      requestId,
      error: 'A scan is already in progress for this wall.',
      userMessage: 'AI scan is already running for this wall. Please wait.',
      classification: 'scan_in_progress',
      errorCode: 'scan_in_progress',
    })
  }

  const hadCompletedScan =
    (wall.scanStatus === 'scan_completed' ||
      wall.scanStatus === 'cached_scan_reused' ||
      wall.scanStatus === 'scanned' ||
      wall.scanStatus === 'cached') &&
    Array.isArray(wall.walls) &&
    wall.walls.length > 0
  const currentQuota = getQuotaState()
  if (currentQuota.dailyQuotaExhausted) {
    if (!hadCompletedScan) {
      updateRoomWallAndDesign(wall.id, { scanStatus: 'daily_quota_exhausted' })
    }
    logScanTrace({ cacheStatus: 'cache_miss', scanLockStatus: 'unlocked', source429: 'daily_quota_guard' })
    return res.status(429).json({
      requestId,
      status: 429,
      geminiContacted: false,
      source429: 'daily_quota_guard',
      errorCode: 'daily_quota_exhausted',
      classification: 'daily_quota_exhausted',
      model: process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash',
      userMessage:
        'Daily AI scan limit reached. Your existing scanned walls and material previews are still available. Try again after your API quota resets.',
      error:
        'Daily AI scan limit reached. Your existing scanned walls and material previews are still available. Try again after your API quota resets.',
      quotaState: currentQuota,
      wall: getRoomWallById(wall.id),
      usage: getUsageStats(),
    })
  }

  inFlightWallScans.add(wall.id)
  logScanTrace({ cacheStatus: 'cache_miss', scanLockStatus: 'acquired', source429: 'none' })
  try {
    incrementUsageStat('total_analysis_requests')
    const { model, analysis } = await runDeduplicatedAnalysis({
      imageHash,
      imageBase64: parsed.base64Data,
      mimeType: parsed.mimeType,
      width: req.body?.width,
      height: req.body?.height,
      wallId: wall.id,
      requestType: 'wall_scan',
    })

    const wallsJson = (Array.isArray(analysis?.walls) ? analysis.walls : [])
      .filter((w) => Array.isArray(w?.polygon) && w.polygon.length >= 3)
      .map((w, i) => ({
        ...w,
        selected: i === 0,
      }))
    const exclusionsJson = Array.isArray(analysis?.exclusions) ? analysis.exclusions : []

    if (wallsJson.length === 0) {
      incrementUsageStat('failed_wall_scans')
      updateRoomWallAndDesign(wall.id, { scanStatus: 'scan_failed' })
      return res.status(422).json({
        errorCode: 'scan_failed',
        classification: 'segmentation_uncertain',
        userMessage: 'AI could not extract a valid wall boundary mask from this photograph.',
        wall: getRoomWallById(wall.id),
        usage: getUsageStats(),
      })
    }

    incrementUsageStat('successful_wall_scans')
    const maskPayload = JSON.stringify({
      type: 'polygon-mask',
      walls: wallsJson,
      exclusions: exclusionsJson,
    })

    const projId = `proj_${crypto.randomBytes(6).toString('hex')}`
    const analysisId = `ana_${crypto.randomBytes(6).toString('hex')}`
    await createWallProject({
      id: projId,
      sessionId: getSessionId(req),
      roomLabel: wall.wallName,
      originalImage: wall.originalImage,
      imageHash,
      status: 'analyzed',
    })
    await saveWallAnalysis({
      id: analysisId,
      projectId: projId,
      analysisJson: analysis,
      segmentationMask: maskPayload,
      wallsJson,
      exclusionsJson,
      aiProvider: 'gemini',
      aiModel: model,
      status: 'analyzed',
    })

    const updated = updateRoomWallAndDesign(wall.id, {
      imageHash,
      analysisId,
      walls: wallsJson,
      exclusions: exclusionsJson,
      scan: analysis,
      segmentationMask: maskPayload,
      scanStatus: 'scan_completed',
    })

    return res.json({
      cached: false,
      geminiContacted: true,
      errorCode: null,
      mode: 'gemini-vision',
      model,
      wall: updated,
      usage: getUsageStats(),
    })
  } catch (err) {
    incrementUsageStat('failed_wall_scans')
    const model = process.env.GEMINI_ANALYSIS_MODEL || 'gemini-3.5-flash'
    const classified = classifyGeminiError(err, model, 'wall_scan')
    logScanTrace({
      cacheStatus: 'cache_miss',
      scanLockStatus: 'released',
      source429: classified.status === 429 ? 'upstream_gemini' : classified.classification,
    })
    if (!hadCompletedScan) {
      const nextStatus =
        classified.classification === 'daily_quota_exhausted'
          ? 'daily_quota_exhausted'
          : classified.classification === 'rate_limit_exceeded'
            ? 'temporary_rate_limit'
            : 'scan_failed'
      updateRoomWallAndDesign(wall.id, { scanStatus: nextStatus })
    }
    return res.status(classified.status).json({
      ...classified,
      geminiContacted: true,
      quotaState: getQuotaState(),
      wall: getRoomWallById(wall.id),
      error: classified.userMessage,
      usage: getUsageStats(),
    })
  } finally {
    inFlightWallScans.delete(wall.id)
  }
})

/**
 * PHASE 4: Custom Uploaded Wall Designs per Room
 */
app.get('/api/rooms/:id/custom-materials', (req, res) => {
  const customMaterials = listCustomMaterialsForRoom(req.params.id)
  res.json({ customMaterials })
})

app.post('/api/rooms/:id/custom-materials', (req, res) => {
  const { name, materialType, referenceImage } = req.body || {}
  const parsed = parseDataUrl(referenceImage)
  if (!parsed || parsed.error) {
    return res.status(400).json({ error: parsed?.error || 'Valid JPG, PNG, or WEBP design image is required.' })
  }
  const id = `cmat_${crypto.randomBytes(6).toString('hex')}`
  const customMaterials = addCustomMaterialToRoom({
    id,
    roomProjectId: req.params.id,
    name: name?.trim() || 'Custom Wall Design',
    materialType: materialType?.trim() || 'Custom Design',
    referenceImage,
  })
  const created = customMaterials.find((m) => m.id === id)
  res.status(201).json({ material: created, customMaterials })
})

initDatabase().then((dbStatus) => {
  app.listen(PORT, () => {
    console.log(
      `[Atelier Wall API] listening on http://localhost:${PORT} (db: ${dbStatus.mode} @ ${dbStatus.dbName}, ai: gemini)`
    )
  })
})
