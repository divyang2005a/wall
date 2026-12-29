-- Atelier Wall: AI Smart Wall Design & Visualization Studio
-- Persistent Relational Schema (SQLite & MySQL 8+ compatible)

CREATE TABLE IF NOT EXISTS categories (
  id VARCHAR(64) PRIMARY KEY,
  code CHAR(1) NOT NULL,
  name VARCHAR(120) NOT NULL,
  tagline VARCHAR(255) NOT NULL,
  description TEXT NOT NULL,
  subcategories_json TEXT NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS material_catalog (
  id VARCHAR(64) PRIMARY KEY,
  category_id VARCHAR(64) NOT NULL,
  subcategory VARCHAR(120) NOT NULL,
  material_name VARCHAR(160) NOT NULL,
  material_type VARCHAR(120) NOT NULL,
  finish_type VARCHAR(64) NOT NULL,
  color VARCHAR(64) NOT NULL,
  texture_type VARCHAR(64) NOT NULL,
  design_style VARCHAR(64) NOT NULL,
  dimensions VARCHAR(80),
  price_tier VARCHAR(32) DEFAULT 'Premium',
  reference_image TEXT,
  material_properties TEXT NOT NULL,
  featured INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wall_projects (
  id VARCHAR(64) PRIMARY KEY,
  session_id VARCHAR(128) NOT NULL,
  room_label VARCHAR(160),
  original_image TEXT NOT NULL,
  image_hash VARCHAR(128),
  selected_material_id VARCHAR(64),
  final_saved_image TEXT,
  status VARCHAR(32) NOT NULL DEFAULT 'uploaded',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS wall_analysis (
  id VARCHAR(64) PRIMARY KEY,
  project_id VARCHAR(64) NOT NULL,
  analysis_json TEXT NOT NULL,
  segmentation_mask TEXT,
  walls_json TEXT NOT NULL,
  exclusions_json TEXT NOT NULL,
  ai_provider VARCHAR(32) DEFAULT 'gemini',
  ai_model VARCHAR(80),
  perspective_info TEXT,
  status VARCHAR(32) NOT NULL DEFAULT 'analyzed',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ai_usage_stats (
  metric_key VARCHAR(64) PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS room_projects (
  id VARCHAR(64) PRIMARY KEY,
  session_id VARCHAR(128) NOT NULL,
  room_name VARCHAR(160) NOT NULL,
  room_width_m REAL NOT NULL DEFAULT 4.8,
  room_depth_m REAL NOT NULL DEFAULT 4.2,
  room_height_m REAL NOT NULL DEFAULT 2.9,
  camera_preset VARCHAR(32) NOT NULL DEFAULT 'perspective',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS room_walls (
  id VARCHAR(64) PRIMARY KEY,
  room_project_id VARCHAR(64) NOT NULL,
  wall_name VARCHAR(160) NOT NULL,
  wall_slot VARCHAR(16) DEFAULT 'front',
  original_image TEXT NOT NULL,
  image_hash VARCHAR(128),
  analysis_id VARCHAR(64),
  walls_json TEXT NOT NULL,
  exclusions_json TEXT NOT NULL,
  scan_json TEXT,
  scan_status VARCHAR(32) DEFAULT 'unscanned',
  segmentation_mask TEXT,
  ai_generated_preview TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (room_project_id) REFERENCES room_projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS wall_designs (
  id VARCHAR(64) PRIMARY KEY,
  wall_id VARCHAR(64) NOT NULL UNIQUE,
  material_id VARCHAR(64),
  grid_rows INTEGER NOT NULL DEFAULT 4,
  grid_columns INTEGER NOT NULL DEFAULT 8,
  grout_gap INTEGER NOT NULL DEFAULT 3,
  tile_width_mm INTEGER NOT NULL DEFAULT 600,
  tile_height_mm INTEGER NOT NULL DEFAULT 1200,
  wall_width_mm INTEGER NOT NULL DEFAULT 3600,
  wall_height_mm INTEGER NOT NULL DEFAULT 2700,
  has_wall_measurements INTEGER NOT NULL DEFAULT 0,
  grout_color VARCHAR(32) NOT NULL DEFAULT '#DCD5CA',
  grout_opacity REAL NOT NULL DEFAULT 0.85,
  grout_style VARCHAR(24) NOT NULL DEFAULT 'solid',
  tile_pattern VARCHAR(32) NOT NULL DEFAULT 'straight',
  grid_mode VARCHAR(24) NOT NULL DEFAULT 'custom',
  show_grid INTEGER NOT NULL DEFAULT 1,
  show_grid_lines INTEGER NOT NULL DEFAULT 1,
  texture_scale REAL NOT NULL DEFAULT 1.0,
  texture_rotation REAL NOT NULL DEFAULT 0.0,
  texture_offset_x REAL NOT NULL DEFAULT 0.0,
  texture_offset_y REAL NOT NULL DEFAULT 0.0,
  texture_brightness REAL NOT NULL DEFAULT 1.0,
  texture_repeat INTEGER NOT NULL DEFAULT 1,
  variation VARCHAR(32) NOT NULL DEFAULT 'natural',
  saved_preview TEXT,
  design_status VARCHAR(32) NOT NULL DEFAULT 'draft',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (wall_id) REFERENCES room_walls(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS custom_materials (
  id VARCHAR(64) PRIMARY KEY,
  room_project_id VARCHAR(64) NOT NULL,
  name VARCHAR(160) NOT NULL,
  material_type VARCHAR(120) NOT NULL DEFAULT 'Custom Design',
  reference_image TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (room_project_id) REFERENCES room_projects(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS design_generations (
  id VARCHAR(64) PRIMARY KEY,
  project_id VARCHAR(64) NOT NULL,
  material_id VARCHAR(64) NOT NULL,
  generated_image TEXT NOT NULL,
  generation_provider VARCHAR(64) NOT NULL DEFAULT 'gemini',
  model_name VARCHAR(80),
  variation VARCHAR(64) DEFAULT 'natural',
  status VARCHAR(32) NOT NULL DEFAULT 'completed',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS favorites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id VARCHAR(128) NOT NULL,
  material_id VARCHAR(64) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (session_id, material_id)
);

CREATE TABLE IF NOT EXISTS visualizations (
  id VARCHAR(64) PRIMARY KEY,
  session_id VARCHAR(128) NOT NULL,
  material_id VARCHAR(64) NOT NULL,
  engine_mode VARCHAR(32) NOT NULL DEFAULT 'gemini',
  wall_quad TEXT NOT NULL,
  variation_config TEXT NOT NULL,
  room_label VARCHAR(160),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
