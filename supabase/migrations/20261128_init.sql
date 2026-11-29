-- =============================================================================
-- SendaMesh PWA — Esquema de Base de Datos Supabase (PostGIS + RLS)
-- Migración inicial reproducible: 20261128_init.sql
-- =============================================================================

-- Habilitar extensión geoespacial
CREATE EXTENSION IF NOT EXISTS postgis;

-- 1. Perfiles de usuario y montañistas
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    callsign VARCHAR(30), -- Señal distintiva, apodo de radio o nodo Mesh
    full_name TEXT NOT NULL DEFAULT 'Montañista',
    emergency_contact_phone TEXT,
    blood_type VARCHAR(5),
    medical_notes TEXT,
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc', NOW())
);

-- Trigger para crear perfil automáticamente al registrarse en Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
BEGIN
    INSERT INTO public.profiles (id, full_name, callsign)
    VALUES (
        NEW.id,
        COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1), 'Montañista'),
        NEW.raw_user_meta_data->>'callsign'
    )
    ON CONFLICT (id) DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 2. Directorio de Repetidoras y Frecuencias de Emergencia (VHF/UHF & Mesh LoRa)
CREATE TABLE IF NOT EXISTS public.radio_repeaters (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(100) NOT NULL,
    zone VARCHAR(100) NOT NULL, -- ej. "Zona Norte - Chaltén"
    tx_freq NUMERIC(7, 4) NOT NULL, -- Frecuencia transmisión repetidora (Escucha montañista)
    rx_freq NUMERIC(7, 4) NOT NULL, -- Frecuencia recepción repetidora (Transmisión montañista)
    offset_mhz NUMERIC(5, 4) GENERATED ALWAYS AS (rx_freq - tx_freq) STORED,
    subtone_type VARCHAR(10) DEFAULT 'NONE', -- 'NONE', 'CTCSS', 'DCS', 'LORA'
    subtone_val VARCHAR(10),                 -- ej. '123.0', '023' o 'LongFast'
    location GEOMETRY(Point, 4326),
    elevation_masl INTEGER,
    organization TEXT,                       -- Guardaparques, Club Andino, Defensa Civil, Red Mesh
    operational_status VARCHAR(20) DEFAULT 'ACTIVE', -- 'ACTIVE', 'MAINTENANCE', 'INACTIVE'
    verified_at TIMESTAMPTZ DEFAULT TIMEZONE('utc', NOW()),
    created_by UUID REFERENCES public.profiles(id)
);

-- 3. Novedades y Puntos Críticos de Sendero (Trail Reports)
CREATE TABLE IF NOT EXISTS public.trail_reports (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    trail_name TEXT NOT NULL,
    category VARCHAR(30) NOT NULL, -- 'WATER_SOURCE', 'BLOCKED_TRAIL', 'CAMP_SITE', 'HAZARD', 'SHELTER'
    severity VARCHAR(15) DEFAULT 'INFO', -- 'INFO', 'WARNING', 'CRITICAL'
    description TEXT NOT NULL,
    location GEOMETRY(Point, 4326) NOT NULL,
    elevation_masl INTEGER,
    water_flow_rate VARCHAR(20), -- 'ABUNDANT', 'LOW', 'DRY', 'FROZEN' (si aplica)
    is_active BOOLEAN DEFAULT TRUE,
    expires_at TIMESTAMPTZ NOT NULL, -- Caducidad para avisos transitorios (ej. nieve/río)
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc', NOW()),
    user_id UUID REFERENCES public.profiles(id)
);

-- 4. Planes de Marcha y Rescate
CREATE TABLE IF NOT EXISTS public.expedition_plans (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) NOT NULL,
    expedition_name TEXT NOT NULL,
    party_size INTEGER NOT NULL DEFAULT 1,
    tent_colors TEXT[],
    gear_summary JSONB, -- Checklists y pesos calculados
    start_time TIMESTAMPTZ NOT NULL,
    dead_drop_time TIMESTAMPTZ NOT NULL, -- Límite tras el cual se dispara alerta
    route_geojson JSONB NOT NULL,
    vhf_channel_primary VARCHAR(20),
    status VARCHAR(20) DEFAULT 'PLANNED', -- 'PLANNED', 'EN_ROUTE', 'COMPLETED', 'OVERDUE'
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc', NOW())
);

-- 5. Comunidad: Feedback, Sugerencias de Features y Comentarios
CREATE TABLE IF NOT EXISTS public.community_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    type VARCHAR(25) NOT NULL DEFAULT 'FEATURE_REQUEST', -- 'FEATURE_REQUEST', 'TRAIL_SUGGESTION', 'BUG', 'COMMENT'
    title VARCHAR(120) NOT NULL,
    description TEXT NOT NULL,
    author_name VARCHAR(60) DEFAULT 'Montañista',
    votes INTEGER NOT NULL DEFAULT 1,
    status VARCHAR(20) DEFAULT 'OPEN', -- 'OPEN', 'PLANNED', 'IN_PROGRESS', 'SHIPPED'
    created_at TIMESTAMPTZ DEFAULT TIMEZONE('utc', NOW()),
    user_id UUID REFERENCES public.profiles(id)
);

-- RPC para sumar votos a una propuesta de la comunidad de forma atómica
CREATE OR REPLACE FUNCTION public.increment_feedback_vote(feedback_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    new_votes INTEGER;
BEGIN
    UPDATE public.community_feedback
    SET votes = votes + 1
    WHERE id = feedback_id
    RETURNING votes INTO new_votes;
    RETURN new_votes;
END;
$$;

-- Índices Espaciales y de Búsqueda
CREATE INDEX IF NOT EXISTS idx_repeaters_location ON public.radio_repeaters USING GIST(location);
CREATE INDEX IF NOT EXISTS idx_trail_reports_location ON public.trail_reports USING GIST(location);
CREATE INDEX IF NOT EXISTS idx_trail_reports_active ON public.trail_reports(is_active, expires_at);
CREATE INDEX IF NOT EXISTS idx_community_feedback_created ON public.community_feedback(created_at DESC);

-- =============================================================================
-- Row Level Security (RLS)
-- =============================================================================
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.radio_repeaters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trail_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expedition_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_feedback ENABLE ROW LEVEL SECURITY;

-- Perfiles: cada usuario lee/edita su propio perfil
CREATE POLICY "Lectura perfil propio" ON public.profiles
    FOR SELECT USING (auth.uid() = id);
CREATE POLICY "Insertar perfil propio" ON public.profiles
    FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY "Actualizar perfil propio" ON public.profiles
    FOR UPDATE USING (auth.uid() = id);

-- Repetidoras: Consulta pública sin credenciales, inserción autenticada
CREATE POLICY "Lectura publica repetidoras" ON public.radio_repeaters
    FOR SELECT USING (true);
CREATE POLICY "Aporte repetidoras autenticados" ON public.radio_repeaters
    FOR INSERT WITH CHECK (auth.role() = 'authenticated');

-- Reportes: Consulta comunitaria total, edición solo autor
CREATE POLICY "Lectura publica reportes activos" ON public.trail_reports
    FOR SELECT USING (is_active = true AND expires_at > NOW());
CREATE POLICY "Crear reportes" ON public.trail_reports
    FOR INSERT WITH CHECK (auth.role() = 'authenticated');
CREATE POLICY "Modificar reportes propios" ON public.trail_reports
    FOR UPDATE USING (auth.uid() = user_id);

-- Planes de expedición: Restricción estricta al propietario
CREATE POLICY "Acceso propio a planes de marcha" ON public.expedition_plans
    FOR ALL USING (auth.uid() = user_id);

-- Feedback comunitario: lectura y envío abierto (con o sin sesión), edición solo autor
CREATE POLICY "Lectura publica feedback" ON public.community_feedback
    FOR SELECT USING (true);
CREATE POLICY "Enviar feedback comunitario" ON public.community_feedback
    FOR INSERT WITH CHECK (true);
CREATE POLICY "Modificar feedback propio" ON public.community_feedback
    FOR UPDATE USING (auth.uid() = user_id);
