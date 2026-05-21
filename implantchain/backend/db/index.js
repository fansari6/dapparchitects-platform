// backend/db/index.js
// Database connection, schema initialization, and all query helpers for ImplantChain.

import pg     from 'pg';
import bcrypt from 'bcryptjs';

const { Pool } = pg;

export const pool = new Pool({
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT || '5432'),
  database: process.env.DB_NAME     || 'implant_chain',
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD || 'postgres',
  max: 10,
  idleTimeoutMillis: 30000,
});

// ─────────────────────────────────────────────────────────────────
// initDb — idempotent schema + seed
// ─────────────────────────────────────────────────────────────────

export async function initDb() {
  const client = await pool.connect();
  try {

    // ── Core tables ──────────────────────────────────────────────

    await client.query(`
      CREATE TABLE IF NOT EXISTS session (
        sid    VARCHAR NOT NULL COLLATE "default",
        sess   JSON    NOT NULL,
        expire TIMESTAMPTZ NOT NULL,
        CONSTRAINT session_pkey PRIMARY KEY (sid)
      );
      CREATE INDEX IF NOT EXISTS IDX_session_expire ON session (expire);
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id             SERIAL PRIMARY KEY,
        username       VARCHAR(100) UNIQUE NOT NULL,
        full_name      VARCHAR(255),
        password_hash  VARCHAR(255) NOT NULL,
        role           VARCHAR(50)  NOT NULL
                       CHECK (role IN ('admin','government','manufacturer',
                                       'distributor','supply_chain','nurse',
                                       'infection_prevention','surgeon')),
        identity_label VARCHAR(150) NOT NULL,
        organization   VARCHAR(255),
        hospital_id    VARCHAR(255),
        email          VARCHAR(255),
        is_active      BOOLEAN NOT NULL DEFAULT TRUE,
        created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_by     VARCHAR(100),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id         SERIAL PRIMARY KEY,
        actor      VARCHAR(100) NOT NULL,
        action     VARCHAR(100) NOT NULL,
        target     VARCHAR(255),
        details    JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS organizations (
        id         SERIAL PRIMARY KEY,
        name       VARCHAR(255) UNIQUE NOT NULL,
        type       VARCHAR(50)  NOT NULL
                   CHECK (type IN ('manufacturer','distributor','other')),
        address    VARCHAR(500),
        contact    VARCHAR(255),
        phone      VARCHAR(50),
        website    VARCHAR(255),
        active     BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        created_by VARCHAR(100)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS hospitals (
        id            SERIAL PRIMARY KEY,
        name          VARCHAR(255) UNIQUE NOT NULL,
        address       VARCHAR(500),
        contact       VARCHAR(255),
        accreditation VARCHAR(100),
        bed_count     INTEGER,
        active        BOOLEAN DEFAULT true,
        created_at    TIMESTAMPTZ DEFAULT NOW(),
        created_by    VARCHAR(100)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS rep_hospitals (
        id            SERIAL PRIMARY KEY,
        rep_username  VARCHAR(100) NOT NULL,
        hospital_name VARCHAR(255) NOT NULL,
        assigned_by   VARCHAR(100),
        assigned_at   TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(rep_username, hospital_name)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS surgeons (
        id             SERIAL PRIMARY KEY,
        surgeon_id     VARCHAR(100) UNIQUE NOT NULL,
        full_name      VARCHAR(255) NOT NULL,
        license_number VARCHAR(100),
        specialty      VARCHAR(100),
        hospital_id    VARCHAR(255),
        hospitals      TEXT[] DEFAULT '{}',
        npi            VARCHAR(20),
        active         BOOLEAN DEFAULT true,
        created_at     TIMESTAMPTZ DEFAULT NOW(),
        created_by     VARCHAR(100)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS device_submissions (
        id              SERIAL PRIMARY KEY,
        udi_di          VARCHAR(100) NOT NULL,
        device_name     VARCHAR(255) NOT NULL,
        manufacturer_id VARCHAR(100) NOT NULL,
        device_category VARCHAR(50)  NOT NULL,
        device_type     VARCHAR(50)  NOT NULL,
        single_use      BOOLEAN DEFAULT false,
        sterile         BOOLEAN DEFAULT true,
        contains_latex  BOOLEAN DEFAULT false,
        mri_safe        VARCHAR(20)  DEFAULT 'conditional',
        body_locations  TEXT,
        indications     TEXT,
        model_number    VARCHAR(100),
        status          VARCHAR(20)  DEFAULT 'pending'
                        CHECK (status IN ('pending','approved','rejected')),
        submitted_by    VARCHAR(100),
        submitted_at    TIMESTAMPTZ  DEFAULT NOW(),
        reviewed_by     VARCHAR(100),
        reviewed_at     TIMESTAMPTZ,
        reject_reason   TEXT
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS device_onboarding_requests (
        id               SERIAL PRIMARY KEY,
        udi_di           VARCHAR(100) NOT NULL,
        device_name      VARCHAR(255) NOT NULL,
        manufacturer_id  VARCHAR(100) NOT NULL,
        device_category  VARCHAR(50)  NOT NULL,
        device_type      VARCHAR(50)  NOT NULL,
        single_use       BOOLEAN DEFAULT false,
        sterile          BOOLEAN DEFAULT true,
        contains_latex   BOOLEAN DEFAULT false,
        mri_safe         VARCHAR(20)  DEFAULT 'conditional',
        body_locations   TEXT,
        model_number     VARCHAR(100),
        gudid_verified   BOOLEAN DEFAULT false,
        gudid_data       JSONB,
        clearance_number VARCHAR(50),
        clearance_type   VARCHAR(20),
        clearance_date   DATE,
        status           VARCHAR(20)  DEFAULT 'pending'
                         CHECK (status IN ('pending','approved','rejected')),
        submitted_by     VARCHAR(100),
        submitted_at     TIMESTAMPTZ  DEFAULT NOW(),
        reviewed_by      VARCHAR(100),
        reviewed_at      TIMESTAMPTZ,
        reject_reason    TEXT
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS iso_cert_uploads (
        id              SERIAL PRIMARY KEY,
        cert_id         VARCHAR(100) NOT NULL,
        manufacturer_id VARCHAR(100) NOT NULL,
        facility_name   VARCHAR(255),
        cert_body       VARCHAR(100),
        issue_date      DATE,
        expiry_date     DATE,
        file_key        VARCHAR(500),
        file_name       VARCHAR(255),
        file_size_bytes INTEGER,
        blockchain_tx   VARCHAR(200),
        status          VARCHAR(20)  DEFAULT 'pending'
                        CHECK (status IN ('pending','uploaded','blockchain_recorded')),
        uploaded_by     VARCHAR(100),
        uploaded_at     TIMESTAMPTZ  DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS lookup_values (
        id         SERIAL PRIMARY KEY,
        category   VARCHAR(100) NOT NULL,
        value      VARCHAR(255) NOT NULL,
        sort_order INTEGER DEFAULT 0,
        active     BOOLEAN DEFAULT true,
        UNIQUE(category, value)
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS cases (
        id               SERIAL PRIMARY KEY,
        case_id          VARCHAR(50) UNIQUE NOT NULL,
        procedure_date   DATE NOT NULL,
        procedure_time   TIME,
        or_room          VARCHAR(50),
        hospital_id      VARCHAR(255) NOT NULL,
        surgeon_id       VARCHAR(100),
        procedure_type   VARCHAR(255),
        device_category  VARCHAR(50),
        required_devices JSONB DEFAULT '[]',
        patient_mrn      VARCHAR(100),
        notes            TEXT,
        status           VARCHAR(20) DEFAULT 'scheduled'
                         CHECK (status IN ('scheduled','in_progress','completed','cancelled')),
        implant_ids      TEXT[] DEFAULT '{}',
        created_by       VARCHAR(100),
        created_at       TIMESTAMPTZ DEFAULT NOW(),
        updated_at       TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS rep_visits (
        id            SERIAL PRIMARY KEY,
        visit_id      VARCHAR(50) UNIQUE NOT NULL,
        rep_username  VARCHAR(100) NOT NULL,
        hospital_id   VARCHAR(255) NOT NULL,
        visit_date    DATE NOT NULL,
        visit_time    TIME,
        purpose       VARCHAR(50) CHECK (purpose IN ('procedure_support','consignment_delivery','training','check_in','other')),
        case_id       VARCHAR(50),
        contact_name  VARCHAR(255),
        notes         TEXT,
        status        VARCHAR(20) DEFAULT 'scheduled'
                      CHECK (status IN ('scheduled','checked_in','completed','cancelled')),
        checked_in_at TIMESTAMPTZ,
        completed_at  TIMESTAMPTZ,
        created_at    TIMESTAMPTZ DEFAULT NOW(),
        updated_at    TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS email_log (
        id           SERIAL PRIMARY KEY,
        recipients   TEXT NOT NULL,
        subject      TEXT NOT NULL,
        type         VARCHAR(50),
        triggered_by VARCHAR(100),
        details      JSONB DEFAULT '{}',
        sent_at      TIMESTAMPTZ DEFAULT NOW()
      );
    `);

    // ── Idempotent migrations ────────────────────────────────────

    await client.query(`ALTER TABLE users     ADD COLUMN IF NOT EXISTS full_name    VARCHAR(255)`);
    await client.query(`ALTER TABLE users     ADD COLUMN IF NOT EXISTS email        VARCHAR(255)`);
    await client.query(`ALTER TABLE surgeons  ADD COLUMN IF NOT EXISTS hospitals    TEXT[] DEFAULT '{}'`);
    await client.query(`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS phone    VARCHAR(50)`);
    await client.query(`ALTER TABLE device_submissions         ADD COLUMN IF NOT EXISTS model_number VARCHAR(100)`);
    await client.query(`ALTER TABLE device_onboarding_requests ADD COLUMN IF NOT EXISTS model_number VARCHAR(100)`);

    // Role migration: doctor → surgeon
    await client.query(`ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check`);
    await client.query(`UPDATE users SET role='surgeon' WHERE role='doctor'`);
    await client.query(`
      ALTER TABLE users ADD CONSTRAINT users_role_check
        CHECK (role IN ('admin','government','manufacturer','distributor',
                        'supply_chain','nurse','infection_prevention','surgeon'))
    `);

    // Surgeon hospital array backfill
    await client.query(`
      UPDATE surgeons SET hospitals = ARRAY[hospital_id]
      WHERE hospital_id IS NOT NULL AND (hospitals IS NULL OR hospitals = '{}')
    `);

    // Email UNIQUE constraint
    try {
      await client.query(`ALTER TABLE users ADD CONSTRAINT users_email_unique UNIQUE (email)`);
    } catch { /* already exists */ }

    // ── Seed data ────────────────────────────────────────────────

    // Lookup values
    await client.query(`
      INSERT INTO lookup_values (category, value, sort_order) VALUES
        ('storage_conditions','Store at room temperature (15-30°C)',1),
        ('storage_conditions','Store below 25°C',2),
        ('storage_conditions','Store below 8°C (refrigerate)',3),
        ('storage_conditions','Store away from light',4),
        ('storage_conditions','Store in a dry place',5),
        ('storage_conditions','Do not freeze',6),
        ('procedure_orthopedic','Total Hip Arthroplasty',1),
        ('procedure_orthopedic','Total Knee Arthroplasty',2),
        ('procedure_orthopedic','Total Shoulder Arthroplasty',3),
        ('procedure_orthopedic','Total Ankle Arthroplasty',4),
        ('procedure_orthopedic','Partial Knee Replacement',5),
        ('procedure_orthopedic','Hip Resurfacing',6),
        ('procedure_orthopedic','Spinal Fusion - Lumbar',7),
        ('procedure_orthopedic','Spinal Fusion - Cervical',8),
        ('procedure_orthopedic','Spinal Fusion - Thoracic',9),
        ('procedure_orthopedic','ALIF - Anterior Lumbar Interbody Fusion',10),
        ('procedure_orthopedic','TLIF - Transforaminal Lumbar Interbody Fusion',11),
        ('procedure_orthopedic','Other',99),
        ('procedure_cardiac','Coronary Artery Bypass Graft (CABG)',1),
        ('procedure_cardiac','Pacemaker Implantation',2),
        ('procedure_cardiac','Defibrillator Implantation',3),
        ('procedure_cardiac','Cardiac Valve Replacement',4),
        ('procedure_cardiac','Stent Placement',5),
        ('procedure_cardiac','Other',99),
        ('procedure_neurosurgery','Spinal Fusion - Lumbar',1),
        ('procedure_neurosurgery','Spinal Fusion - Cervical',2),
        ('procedure_neurosurgery','Spinal Fusion - Thoracic',3),
        ('procedure_neurosurgery','ALIF - Anterior Lumbar Interbody Fusion',4),
        ('procedure_neurosurgery','TLIF - Transforaminal Lumbar Interbody Fusion',5),
        ('procedure_neurosurgery','Deep Brain Stimulation',6),
        ('procedure_neurosurgery','Spinal Cord Stimulator Implantation',7),
        ('procedure_neurosurgery','Ventricular Shunt Placement',8),
        ('procedure_neurosurgery','Craniotomy',9),
        ('procedure_neurosurgery','Other',99),
        ('procedure_general_surgery','Hernia Repair with Mesh',1),
        ('procedure_general_surgery','Breast Reconstruction',2),
        ('procedure_general_surgery','Laparoscopic Cholecystectomy',3),
        ('procedure_general_surgery','Other',99),
        ('location_orthopedic','Left Hip',1),('location_orthopedic','Right Hip',2),
        ('location_orthopedic','Left Knee',3),('location_orthopedic','Right Knee',4),
        ('location_orthopedic','Left Shoulder',5),('location_orthopedic','Right Shoulder',6),
        ('location_orthopedic','Left Ankle',7),('location_orthopedic','Right Ankle',8),
        ('location_orthopedic','Cervical Spine (C1-C7)',9),('location_orthopedic','Thoracic Spine (T1-T12)',10),
        ('location_orthopedic','Lumbar Spine (L1-L5)',11),('location_orthopedic','L3/L4',12),
        ('location_orthopedic','L4/L5',13),('location_orthopedic','L5/S1',14),
        ('location_cardiac','Left Coronary Artery',1),('location_cardiac','Right Coronary Artery',2),
        ('location_cardiac','Aortic Valve',3),('location_cardiac','Mitral Valve',4),
        ('location_cardiac','Tricuspid Valve',5),('location_cardiac','Pulmonary Valve',6),
        ('location_cardiac','Left Ventricle',7),('location_cardiac','Right Ventricle',8),
        ('location_neurosurgery','Cervical Spine (C1-C7)',1),('location_neurosurgery','Thoracic Spine (T1-T12)',2),
        ('location_neurosurgery','Lumbar Spine (L1-L5)',3),('location_neurosurgery','L3/L4',4),
        ('location_neurosurgery','L4/L5',5),('location_neurosurgery','L5/S1',6),
        ('location_neurosurgery','Brain - Left Hemisphere',7),('location_neurosurgery','Brain - Right Hemisphere',8),
        ('location_neurosurgery','Cranium',9),
        ('location_general_surgery','Abdomen',1),('location_general_surgery','Pelvis',2),
        ('location_general_surgery','Groin - Left',3),('location_general_surgery','Groin - Right',4),
        ('location_general_surgery','Left Breast',5),('location_general_surgery','Right Breast',6),
        ('location_type_joint','Left Hip',1),('location_type_joint','Right Hip',2),
        ('location_type_joint','Left Knee',3),('location_type_joint','Right Knee',4),
        ('location_type_joint','Left Shoulder',5),('location_type_joint','Right Shoulder',6),
        ('location_type_joint','Left Ankle',7),('location_type_joint','Right Ankle',8),
        ('location_type_pacemaker','Left Ventricle',1),('location_type_pacemaker','Right Ventricle',2),
        ('location_type_pacemaker','Left Atrium',3),('location_type_pacemaker','Right Atrium',4),
        ('location_type_defibrillator','Left Ventricle',1),('location_type_defibrillator','Right Ventricle',2),
        ('location_type_valve','Aortic Valve',1),('location_type_valve','Mitral Valve',2),
        ('location_type_valve','Tricuspid Valve',3),('location_type_valve','Pulmonary Valve',4),
        ('location_type_recorder','Left Ventricle',1),('location_type_recorder','Right Ventricle',2),
        ('location_type_recorder','Left Coronary Artery',3),('location_type_recorder','Right Coronary Artery',4),
        ('location_type_stent','Left Coronary Artery',1),('location_type_stent','Right Coronary Artery',2),
        ('location_type_stent','Aorta',3),('location_type_stent','Femoral Artery',4),
        ('location_type_cage','Cervical Spine (C1-C7)',1),('location_type_cage','L3/L4',2),
        ('location_type_cage','L4/L5',3),('location_type_cage','L5/S1',4),('location_type_cage','Thoracic Spine (T1-T12)',5),
        ('location_type_rod','Cervical Spine (C1-C7)',1),('location_type_rod','Thoracic Spine (T1-T12)',2),
        ('location_type_rod','Lumbar Spine (L1-L5)',3),('location_type_rod','L3/L4',4),
        ('location_type_rod','L4/L5',5),('location_type_rod','L5/S1',6),
        ('location_type_spacer','L3/L4',1),('location_type_spacer','L4/L5',2),
        ('location_type_spacer','L5/S1',3),('location_type_spacer','Cervical Spine (C1-C7)',4),
        ('location_type_stimulator','Lumbar Spine (L1-L5)',1),('location_type_stimulator','Thoracic Spine (T1-T12)',2),
        ('location_type_stimulator','Cervical Spine (C1-C7)',3),
        ('location_type_shunt_valve','Brain - Left Hemisphere',1),('location_type_shunt_valve','Brain - Right Hemisphere',2),
        ('location_type_shunt_valve','Cranium',3),
        ('location_type_cranial_plate','Cranium',1),
        ('location_type_mesh','Abdomen',1),('location_type_mesh','Pelvis',2),
        ('location_type_mesh','Groin - Left',3),('location_type_mesh','Groin - Right',4),
        ('location_type_tissue_expander','Left Breast',1),('location_type_tissue_expander','Right Breast',2),
        ('location_type_screw','Left Hip',1),('location_type_screw','Right Hip',2),
        ('location_type_screw','Cervical Spine (C1-C7)',3),('location_type_screw','Lumbar Spine (L1-L5)',4),
        ('location_type_screw','L3/L4',5),('location_type_screw','L4/L5',6),('location_type_screw','L5/S1',7),
        ('location_type_plate','Left Hip',1),('location_type_plate','Right Hip',2),
        ('location_type_plate','Cervical Spine (C1-C7)',3),('location_type_plate','Cranium',4),
        ('location_type_biologic','Left Knee',1),('location_type_biologic','Right Knee',2),
        ('location_type_biologic','Left Hip',3),('location_type_biologic','Right Hip',4),
        ('location_type_biologic','Left Shoulder',5),('location_type_biologic','Right Shoulder',6),
        ('location_type_bone_cement','Left Hip',1),('location_type_bone_cement','Right Hip',2),
        ('location_type_bone_cement','Left Knee',3),('location_type_bone_cement','Right Knee',4),
        ('location_type_vad','Left Ventricle',1),('location_type_vad','Right Ventricle',2),
        ('location_type_balloon_pump','Aorta',1),
        ('location_type_drug_pump','Lumbar Spine (L1-L5)',1),('location_type_drug_pump','Abdomen',2),
        ('explant_reason','Revision - Component failure',1),('explant_reason','Revision - Loosening',2),
        ('explant_reason','Revision - Instability',3),('explant_reason','Revision - Wear',4),
        ('explant_reason','Infection',5),('explant_reason','Recall',6),
        ('explant_reason','Malfunction',7),('explant_reason','Patient request',8),
        ('explant_reason','Death',9),('explant_reason','Other',99),
        ('disposition','Returned to rep',1),('disposition','Sent to lab for analysis',2),
        ('disposition','Destroyed',3),('disposition','Retained by patient',4),
        ('opened_not_implanted_reason','Wrong size',1),('opened_not_implanted_reason','Contaminated',2),
        ('opened_not_implanted_reason','Procedure cancelled',3),('opened_not_implanted_reason','Damaged packaging',4),
        ('opened_not_implanted_reason','Device defect identified',5),('opened_not_implanted_reason','Other',99)
      ON CONFLICT (category, value) DO NOTHING;
    `);

    // Seed users (only when table is empty)
    const { rows: userCount } = await client.query('SELECT COUNT(*) FROM users');
    if (parseInt(userCount[0].count) === 0) {
      console.log('Seeding default users...');
      const seeds = [
        { username:'adminUser',        password: process.env.ADMIN_PASSWORD || 'Admin@1234', role:'admin',               label:'adminUser',        org:'DApp Architects',     hosp:null,                  fullName:'System Administrator'    },
        { username:'government1',      password:'Gov1-1234',      role:'government',           label:'government1',      org:'FDA',                 hosp:null,                  fullName:'James Wilson, FDA'       },
        { username:'infectionprev1',   password:'IP1-1234',       role:'infection_prevention', label:'infectionprev1',   org:'Infection Prevention',hosp:null,                  fullName:'Sarah Chen, RN, CIC'     },
        { username:'stryker',          password:'Stryker@1234',   role:'manufacturer',         label:'stryker',          org:'Stryker Corporation', hosp:null,                  fullName:'Stryker Representative'  },
        { username:'medtronic',        password:'Medtronic@1234', role:'manufacturer',         label:'medtronic',        org:'Medtronic',           hosp:null,                  fullName:'Medtronic Representative'},
        { username:'smithnephew',      password:'Smith@1234',     role:'manufacturer',         label:'smithnephew',      org:'Smith & Nephew',      hosp:null,                  fullName:'Smith & Nephew Rep'      },
        { username:'abbott',           password:'Abbott@1234',    role:'manufacturer',         label:'abbott',           org:'Abbott',              hosp:null,                  fullName:'Abbott Representative'   },
        { username:'ethicon',          password:'Ethicon@1234',   role:'manufacturer',         label:'ethicon',          org:'Ethicon',             hosp:null,                  fullName:'Ethicon Representative'  },
        { username:'allergan',         password:'Allergan@1234',  role:'manufacturer',         label:'allergan',         org:'Allergan',            hosp:null,                  fullName:'Allergan Representative' },
        { username:'rep-memorial',     password:'Rep-Mem@1234',   role:'distributor',          label:'rep-memorial',     org:'DApp MedTech Rep',    hosp:'Memorial Hospital',   fullName:'Michael Torres'          },
        { username:'rep-university',   password:'Rep-Uni@1234',   role:'distributor',          label:'rep-university',   org:'DApp MedTech Rep',    hosp:'University Hospital', fullName:'Jennifer Adams'          },
        { username:'sc-memorial',      password:'SC-Mem@1234',    role:'supply_chain',         label:'sc-memorial',      org:'Memorial Hospital',   hosp:'Memorial Hospital',   fullName:'Robert Kim'              },
        { username:'sc-university',    password:'SC-Uni@1234',    role:'supply_chain',         label:'sc-university',    org:'University Hospital', hosp:'University Hospital', fullName:'Lisa Johnson'            },
        { username:'nurse-memorial',   password:'Nurse-Mem@1234', role:'nurse',                label:'nurse-memorial',   org:'Memorial Hospital',   hosp:'Memorial Hospital',   fullName:'Nancy Williams RN'       },
        { username:'nurse-university', password:'Nurse-Uni@1234', role:'nurse',                label:'nurse-university', org:'University Hospital', hosp:'University Hospital', fullName:'Kevin Davis RN'          },
        { username:'ip-memorial',      password:'IP-Mem@1234',    role:'infection_prevention', label:'ip-memorial',      org:'Memorial Hospital',   hosp:'Memorial Hospital',   fullName:'Patricia Moore, RN, CIC' },
        { username:'ip-university',    password:'IP-Uni@1234',    role:'infection_prevention', label:'ip-university',    org:'University Hospital', hosp:'University Hospital', fullName:'David Park, RN, CIC'     },
      ];
      for (const s of seeds) {
        const hash = await bcrypt.hash(s.password, 12);
        await client.query(
          `INSERT INTO users (username, full_name, password_hash, role, identity_label, organization, hospital_id, created_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'system') ON CONFLICT (username) DO NOTHING`,
          [s.username, s.fullName||null, hash, s.role, s.label, s.org||null, s.hosp||null]
        );
      }
      console.log('✅ Default users seeded');
    }

    // Seed emails for demo users (always update to latest values)
    const emailMap = [
      ['adminUser',       'admin@implantchain.com'],
      ['government1',     'regulatory@fda.gov'],
      ['infectionprev1',  'ip@healthsystem.org'],
      ['ip-memorial',     'ip@memorialhospital.org'],
      ['ip-university',   'ip@universityhospital.org'],
      ['stryker',         'user@stryker.com'],
      ['medtronic',       'user@medtronic.com'],
      ['smithnephew',     'user@smith-nephew.com'],
      ['abbott',          'user@abbott.com'],
      ['ethicon',         'user@ethicon.com'],
      ['allergan',        'user@allergan.com'],
      ['rep-memorial',    'rep@memorialhospital.org'],
      ['rep-university',  'rep@universityhospital.org'],
      ['sc-memorial',     'supplychain@memorialhospital.org'],
      ['sc-university',   'supplychain@universityhospital.org'],
      ['nurse-memorial',  'nurse@memorialhospital.org'],
      ['nurse-university','nurse@universityhospital.org'],
    ];
    for (const [uname, email] of emailMap) {
      await client.query(
        `UPDATE users SET email = $1 WHERE username = $2 AND (email IS NULL OR email = '')`,
        [email, uname]
      );
    }

    // Seed full names for demo users (always update to latest values)
    const nameMap = [
      ['adminUser',        'System Administrator'],
      ['government1',      'James Wilson, FDA'],
      ['infectionprev1',   'Sarah Chen, RN, CIC'],
      ['ip-memorial',      'Patricia Moore, RN, CIC'],
      ['ip-university',    'David Park, RN, CIC'],
      ['stryker',          'Stryker Representative'],
      ['medtronic',        'Medtronic Representative'],
      ['smithnephew',      'Smith & Nephew Rep'],
      ['abbott',           'Abbott Representative'],
      ['ethicon',          'Ethicon Representative'],
      ['allergan',         'Allergan Representative'],
      ['rep-memorial',     'Michael Torres'],
      ['rep-university',   'Jennifer Adams'],
      ['sc-memorial',      'Robert Kim'],
      ['sc-university',    'Lisa Johnson'],
      ['nurse-memorial',   'Nancy Williams RN'],
      ['nurse-university', 'Kevin Davis RN'],
    ];
    for (const [uname, fullName] of nameMap) {
      await client.query(
        `UPDATE users SET full_name = $1 WHERE username = $2`,
        [fullName, uname]
      );
    }

    // Seed hospitals
    await client.query(`
      INSERT INTO hospitals (name, address, contact, accreditation, bed_count, created_by) VALUES
        ('Memorial Hospital',   '1234 Medical Center Drive, Chicago, IL 60601', 'admin@memorialhospital.org', 'JC-2024-001234', 450, 'system'),
        ('University Hospital', '5678 University Ave, Chicago, IL 60637',       'admin@uhospital.org',        'JC-2024-005678', 600, 'system')
      ON CONFLICT (name) DO NOTHING
    `);

    // Seed organizations
    await client.query(`
      INSERT INTO organizations (name, type, address, contact, website, created_by) VALUES
        ('Stryker Corporation', 'manufacturer', '2825 Airview Blvd, Kalamazoo, MI 49002',    'contact@stryker.com',      'https://www.stryker.com',     'system'),
        ('Medtronic',           'manufacturer', '710 Medtronic Pkwy, Minneapolis, MN 55432', 'contact@medtronic.com',    'https://www.medtronic.com',   'system'),
        ('Smith & Nephew',      'manufacturer', '1450 Brooks Rd, Memphis, TN 38116',         'contact@smith-nephew.com', 'https://www.smith-nephew.com','system'),
        ('Abbott',              'manufacturer', '100 Abbott Park Rd, Abbott Park, IL 60064', 'contact@abbott.com',       'https://www.abbott.com',      'system'),
        ('Ethicon',             'manufacturer', 'US Highway 22, Somerville, NJ 08876',       'contact@ethicon.com',      'https://www.ethicon.com',     'system'),
        ('Allergan',            'manufacturer', '2525 Dupont Dr, Irvine, CA 92612',          'contact@allergan.com',     'https://www.allergan.com',    'system'),
        ('DApp MedTech Rep',    'distributor',  '100 Rep Center Drive, Chicago, IL 60601',   'reps@dappmedtech.com',     'https://dapparchitects.com',  'system')
      ON CONFLICT (name) DO NOTHING
    `);

    // Seed rep hospital assignments
    await client.query(`
      INSERT INTO rep_hospitals (rep_username, hospital_name, assigned_by) VALUES
        ('rep-memorial',   'Memorial Hospital',   'system'),
        ('rep-university', 'University Hospital', 'system')
      ON CONFLICT DO NOTHING
    `);

    // Seed surgeons (with license numbers and NPI)
    await client.query(`
      INSERT INTO surgeons (surgeon_id, full_name, license_number, npi, specialty, hospitals, created_by) VALUES
        ('DR-JOHNSON-ORTH',   'Dr. Robert Johnson',   'IL-MD-2018-4421', '1234567890', 'Orthopedic Surgery', '{"Memorial Hospital"}',                       'system'),
        ('DR-RODRIGUEZ-CARD', 'Dr. Carlos Rodriguez', 'IL-MD-2015-3892', '2345678901', 'Cardiac Surgery',    '{"Memorial Hospital","University Hospital"}', 'system'),
        ('DR-CHEN-NEURO',     'Dr. Wei Chen',         'IL-MD-2017-5103', '3456789012', 'Neurosurgery',       '{"Memorial Hospital"}',                       'system'),
        ('DR-WILLIAMS-CARD',  'Dr. Sarah Williams',   'IL-MD-2019-2274', '4567890123', 'Cardiac Surgery',    '{"Memorial Hospital"}',                       'system'),
        ('DR-SMITH-ORTH',     'Dr. James Smith',      'IL-MD-2016-6617', '5678901234', 'Orthopedic Surgery', '{"University Hospital"}',                     'system'),
        ('DR-DAVIS-GEN',      'Dr. Emily Davis',      'IL-MD-2020-1198', '6789012345', 'General Surgery',    '{"University Hospital"}',                     'system'),
        ('DR-WILSON-CARD',    'Dr. Michael Wilson',   'IL-MD-2014-7743', '7890123456', 'Cardiac Surgery',    '{"University Hospital"}',                     'system'),
        ('DR-BROWN-GEN',      'Dr. Patricia Brown',   'IL-MD-2018-3356', '8901234567', 'General Surgery',    '{"Memorial Hospital"}',                       'system'),
        ('DR-TAYLOR-ORTH',    'Dr. Mark Taylor',      'IL-MD-2013-9921', '9012345678', 'Orthopedic Surgery', '{"Memorial Hospital"}',                       'system'),
        ('DR-PATEL-NEURO',    'Dr. Anita Patel',      'IL-MD-2021-4482', '0123456789', 'Neurosurgery',       '{"Memorial Hospital"}',                       'system')
      ON CONFLICT (surgeon_id) DO NOTHING
    `);

    // Update existing surgeons with license/NPI if missing
    const surgeonDetails = [
      ['DR-JOHNSON-ORTH',   'IL-MD-2018-4421', '1234567890'],
      ['DR-RODRIGUEZ-CARD', 'IL-MD-2015-3892', '2345678901'],
      ['DR-CHEN-NEURO',     'IL-MD-2017-5103', '3456789012'],
      ['DR-WILLIAMS-CARD',  'IL-MD-2019-2274', '4567890123'],
      ['DR-SMITH-ORTH',     'IL-MD-2016-6617', '5678901234'],
      ['DR-DAVIS-GEN',      'IL-MD-2020-1198', '6789012345'],
      ['DR-WILSON-CARD',    'IL-MD-2014-7743', '7890123456'],
      ['DR-BROWN-GEN',      'IL-MD-2018-3356', '8901234567'],
      ['DR-TAYLOR-ORTH',    'IL-MD-2013-9921', '9012345678'],
      ['DR-PATEL-NEURO',    'IL-MD-2021-4482', '0123456789'],
    ];
    for (const [surgeonId, license, npi] of surgeonDetails) {
      await client.query(
        `UPDATE surgeons SET license_number = $1, npi = $2 WHERE surgeon_id = $3`,
        [license, npi, surgeonId]
      );
    }

  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════
// USER QUERIES
// ═══════════════════════════════════════════════════

export async function findUserByEmail(email) {
  const { rows } = await pool.query(
    'SELECT * FROM users WHERE LOWER(email) = LOWER($1) AND is_active = true',
    [email]
  );
  return rows[0] || null;
}

export async function findUserByUsername(username) {
  const { rows } = await pool.query('SELECT * FROM users WHERE username = $1', [username]);
  return rows[0] || null;
}

export async function getAllUsers() {
  const { rows } = await pool.query(
    `SELECT id, username, full_name, role, identity_label, organization, hospital_id,
            email, is_active, created_at, created_by, updated_at
     FROM users ORDER BY role, username ASC`
  );
  return rows;
}

export async function getUsersByRole(role) {
  const { rows } = await pool.query(
    `SELECT username, role, organization, hospital_id
     FROM users WHERE role = $1 AND is_active = TRUE ORDER BY username ASC`,
    [role]
  );
  return rows;
}

export async function createUser({ username, passwordHash, role, identityLabel,
  organization, hospitalId, fullName, createdBy }) {
  const { rows } = await pool.query(
    `INSERT INTO users (username, full_name, password_hash, role, identity_label,
                        organization, hospital_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id, username, full_name, role, identity_label, organization,
               hospital_id, is_active, created_at`,
    [username, fullName||null, passwordHash, role, identityLabel,
     organization||null, hospitalId||null, createdBy]
  );
  return rows[0];
}

export async function setUserActive(username, isActive) {
  const { rows } = await pool.query(
    `UPDATE users SET is_active = $1, updated_at = NOW()
     WHERE username = $2 RETURNING id, username, is_active`,
    [isActive, username]
  );
  return rows[0] || null;
}

export async function updateUserFullName(username, fullName) {
  const { rows } = await pool.query(
    `UPDATE users SET full_name = $1, updated_at = NOW()
     WHERE username = $2 RETURNING id, username, full_name`,
    [fullName||null, username]
  );
  return rows[0] || null;
}

// ═══════════════════════════════════════════════════
// DEVICE SUBMISSIONS
// ═══════════════════════════════════════════════════

export async function createDeviceSubmission({ udiDI, deviceName, manufacturerId,
  deviceCategory, deviceType, singleUse, sterile, containsLatex, mriSafe,
  bodyLocations, indications, modelNumber, submittedBy }) {
  const { rows } = await pool.query(
    `INSERT INTO device_submissions
     (udi_di, device_name, manufacturer_id, device_category, device_type,
      single_use, sterile, contains_latex, mri_safe, body_locations,
      indications, model_number, submitted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [udiDI, deviceName, manufacturerId, deviceCategory, deviceType,
     !!singleUse, !!sterile, !!containsLatex, mriSafe||'conditional',
     Array.isArray(bodyLocations) ? bodyLocations.join(',') : (bodyLocations||''),
     indications||null, modelNumber||null, submittedBy]
  );
  return rows[0];
}

export async function getDeviceSubmissions(status, manufacturerId) {
  const conditions = [];
  const params = [];
  if (status)         { conditions.push(`status = $${params.length+1}`);          params.push(status); }
  if (manufacturerId) { conditions.push(`manufacturer_id = $${params.length+1}`); params.push(manufacturerId); }
  const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
  const { rows } = await pool.query(
    `SELECT * FROM device_submissions${where} ORDER BY submitted_at DESC`, params
  );
  return rows;
}

export async function getDeviceSubmissionById(id) {
  const { rows } = await pool.query('SELECT * FROM device_submissions WHERE id = $1', [id]);
  return rows[0] || null;
}

export async function reviewDeviceSubmission({ id, status, reviewedBy, rejectReason }) {
  const { rows } = await pool.query(
    `UPDATE device_submissions
     SET status = $1, reviewed_by = $2, reviewed_at = NOW(), reject_reason = $3
     WHERE id = $4 RETURNING *`,
    [status, reviewedBy, rejectReason||null, id]
  );
  return rows[0];
}

// ═══════════════════════════════════════════════════
// DEVICE ONBOARDING REQUESTS
// ═══════════════════════════════════════════════════

export async function createOnboardingRequest({ udiDI, deviceName, manufacturerId,
  deviceCategory, deviceType, singleUse, sterile, containsLatex, mriSafe,
  bodyLocations, gudidVerified, gudidData, clearanceNumber, clearanceType,
  clearanceDate, modelNumber, submittedBy }) {
  const { rows } = await pool.query(
    `INSERT INTO device_onboarding_requests
     (udi_di, device_name, manufacturer_id, device_category, device_type,
      single_use, sterile, contains_latex, mri_safe, body_locations,
      gudid_verified, gudid_data, clearance_number, clearance_type,
      clearance_date, model_number, submitted_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING *`,
    [udiDI, deviceName, manufacturerId, deviceCategory, deviceType,
     !!singleUse, !!sterile, !!containsLatex, mriSafe||'conditional',
     Array.isArray(bodyLocations) ? bodyLocations.join(',') : (bodyLocations||''),
     !!gudidVerified, gudidData ? JSON.stringify(gudidData) : null,
     clearanceNumber||null, clearanceType||null, clearanceDate||null,
     modelNumber||null, submittedBy]
  );
  return rows[0];
}

export async function getOnboardingRequests(status) {
  const where = status ? ' WHERE status = $1' : '';
  const { rows } = await pool.query(
    `SELECT * FROM device_onboarding_requests${where} ORDER BY submitted_at DESC`,
    status ? [status] : []
  );
  return rows;
}

export async function reviewOnboardingRequest({ id, status, reviewedBy, rejectReason }) {
  const { rows } = await pool.query(
    `UPDATE device_onboarding_requests
     SET status = $1, reviewed_by = $2, reviewed_at = NOW(), reject_reason = $3
     WHERE id = $4 RETURNING *`,
    [status, reviewedBy, rejectReason||null, id]
  );
  return rows[0];
}

// ═══════════════════════════════════════════════════
// ISO CERT UPLOADS
// ═══════════════════════════════════════════════════

export async function createIsoCertUpload({ certId, manufacturerId, facilityName,
  certBody, issueDate, expiryDate, fileKey, fileName, fileSizeBytes, uploadedBy }) {
  const { rows } = await pool.query(
    `INSERT INTO iso_cert_uploads
     (cert_id, manufacturer_id, facility_name, cert_body, issue_date, expiry_date,
      file_key, file_name, file_size_bytes, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
    [certId, manufacturerId, facilityName||null, certBody||null,
     issueDate||null, expiryDate||null, fileKey||null, fileName||null,
     fileSizeBytes||null, uploadedBy]
  );
  return rows[0];
}

export async function getIsoCertUploads(manufacturerId) {
  const where = manufacturerId ? ' WHERE manufacturer_id = $1' : '';
  const { rows } = await pool.query(
    `SELECT * FROM iso_cert_uploads${where} ORDER BY uploaded_at DESC`,
    manufacturerId ? [manufacturerId] : []
  );
  return rows;
}

export async function markIsoCertOnChain(id, blockchainTx) {
  const { rows } = await pool.query(
    `UPDATE iso_cert_uploads SET status = 'blockchain_recorded', blockchain_tx = $1 WHERE id = $2 RETURNING *`,
    [blockchainTx, id]
  );
  return rows[0];
}

// ═══════════════════════════════════════════════════
// LOOKUP VALUES
// ═══════════════════════════════════════════════════

export async function getLookupValues(category) {
  const { rows } = await pool.query(
    `SELECT value FROM lookup_values WHERE category = $1 AND active = true ORDER BY sort_order, value`,
    [category]
  );
  return rows.map(r => r.value);
}

export async function getAllLookupValues() {
  const { rows } = await pool.query(
    `SELECT * FROM lookup_values WHERE active = true ORDER BY category, sort_order, value`
  );
  return rows;
}

export async function upsertLookupValue({ category, value, sortOrder }) {
  const { rows } = await pool.query(
    `INSERT INTO lookup_values (category, value, sort_order) VALUES ($1,$2,$3)
     ON CONFLICT (category, value) DO UPDATE SET active = true, sort_order = $3 RETURNING *`,
    [category, value, sortOrder||0]
  );
  return rows[0];
}

export async function deleteLookupValue(id) {
  await pool.query('UPDATE lookup_values SET active = false WHERE id = $1', [id]);
}

// ═══════════════════════════════════════════════════
// ORGANIZATIONS
// ═══════════════════════════════════════════════════

export async function getOrganizations() {
  const { rows } = await pool.query(`SELECT * FROM organizations WHERE active = true ORDER BY type, name`);
  return rows;
}

export async function createOrganization({ name, type, address, contact, phone, website, createdBy }) {
  const { rows } = await pool.query(
    `INSERT INTO organizations (name, type, address, contact, phone, website, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (name) DO UPDATE
       SET type=EXCLUDED.type, address=EXCLUDED.address, contact=EXCLUDED.contact,
           phone=EXCLUDED.phone, website=EXCLUDED.website, active=true
     RETURNING *`,
    [name, type, address||null, contact||null, phone||null, website||null, createdBy]
  );
  return rows[0];
}

export async function updateOrganization(id, { name, type, address, contact, phone, website }) {
  const { rows } = await pool.query(
    `UPDATE organizations SET name=$1, type=$2, address=$3, contact=$4, phone=$5, website=$6
     WHERE id=$7 RETURNING *`,
    [name, type, address||null, contact||null, phone||null, website||null, id]
  );
  return rows[0];
}

export async function deleteOrganization(id) {
  await pool.query('UPDATE organizations SET active = false WHERE id = $1', [id]);
}

// ═══════════════════════════════════════════════════
// HOSPITALS
// ═══════════════════════════════════════════════════

export async function getHospitals() {
  const { rows } = await pool.query(`SELECT * FROM hospitals WHERE active = true ORDER BY name`);
  return rows;
}

export async function getHospitalByName(name) {
  const { rows } = await pool.query(
    'SELECT * FROM hospitals WHERE LOWER(name) = LOWER($1) AND active = true LIMIT 1', [name]
  );
  return rows[0] || null;
}

export async function createHospital({ name, address, contact, accreditation, bedCount, createdBy }) {
  const { rows } = await pool.query(
    `INSERT INTO hospitals (name, address, contact, accreditation, bed_count, created_by)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (name) DO UPDATE
       SET address=EXCLUDED.address, contact=EXCLUDED.contact,
           accreditation=EXCLUDED.accreditation, bed_count=EXCLUDED.bed_count, active=true
     RETURNING *`,
    [name, address||null, contact||null, accreditation||null, bedCount||null, createdBy]
  );
  return rows[0];
}

export async function updateHospital(id, { name, address, contact, accreditation, bedCount }) {
  const { rows } = await pool.query(
    `UPDATE hospitals SET name=$1, address=$2, contact=$3, accreditation=$4, bed_count=$5
     WHERE id=$6 RETURNING *`,
    [name, address||null, contact||null, accreditation||null, bedCount||null, id]
  );
  return rows[0];
}

export async function deleteHospital(id) {
  await pool.query('UPDATE hospitals SET active = false WHERE id = $1', [id]);
}

// ═══════════════════════════════════════════════════
// SURGEONS
// ═══════════════════════════════════════════════════

export async function getSurgeons(hospitalId, specialty) {
  const conditions = ['active = true'];
  const params = [];
  if (hospitalId) { params.push(hospitalId); conditions.push(`hospitals @> ARRAY[$${params.length}]`); }
  if (specialty)  { params.push(specialty);  conditions.push(`LOWER(specialty) LIKE LOWER($${params.length})`); }
  const { rows } = await pool.query(
    `SELECT * FROM surgeons WHERE ${conditions.join(' AND ')} ORDER BY specialty, full_name`, params
  );
  return rows;
}

export async function createSurgeon({ surgeonId, fullName, licenseNumber, specialty, hospitals, npi, createdBy }) {
  const hospitalArr = Array.isArray(hospitals) ? hospitals : (hospitals ? [hospitals] : []);
  const { rows } = await pool.query(
    `INSERT INTO surgeons (surgeon_id, full_name, license_number, specialty, hospitals, npi, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (surgeon_id) DO UPDATE
       SET full_name=EXCLUDED.full_name, license_number=EXCLUDED.license_number,
           specialty=EXCLUDED.specialty, hospitals=EXCLUDED.hospitals, npi=EXCLUDED.npi, active=true
     RETURNING *`,
    [surgeonId, fullName, licenseNumber||null, specialty||null, hospitalArr, npi||null, createdBy]
  );
  return rows[0];
}

export async function updateSurgeon(id, { fullName, licenseNumber, specialty, hospitals, npi }) {
  const hospitalArr = Array.isArray(hospitals) ? hospitals : (hospitals ? [hospitals] : []);
  const { rows } = await pool.query(
    `UPDATE surgeons SET full_name=$1, license_number=$2, specialty=$3, hospitals=$4, npi=$5
     WHERE id=$6 RETURNING *`,
    [fullName, licenseNumber||null, specialty||null, hospitalArr, npi||null, id]
  );
  return rows[0];
}

export async function deleteSurgeon(id) {
  await pool.query('UPDATE surgeons SET active = false WHERE id = $1', [id]);
}

export async function setSurgeonActive(id, isActive) {
  const { rows } = await pool.query(
    `UPDATE surgeons SET active = $1 WHERE id = $2 RETURNING *`, [isActive, id]
  );
  return rows[0] || null;
}

// ═══════════════════════════════════════════════════
// REP HOSPITAL ASSIGNMENTS
// ═══════════════════════════════════════════════════

export async function getRepHospitals(repUsername) {
  const { rows } = await pool.query(
    'SELECT hospital_name FROM rep_hospitals WHERE rep_username = $1 ORDER BY hospital_name',
    [repUsername]
  );
  return rows.map(r => r.hospital_name);
}

export async function setRepHospitals(repUsername, hospitalNames, assignedBy) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM rep_hospitals WHERE rep_username = $1', [repUsername]);
    for (const name of hospitalNames) {
      await client.query(
        'INSERT INTO rep_hospitals (rep_username, hospital_name, assigned_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [repUsername, name, assignedBy || 'admin']
      );
    }
    await client.query('COMMIT');
    return hospitalNames;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════
// AUDIT LOG
// ═══════════════════════════════════════════════════

export async function addAuditLog({ actor, action, target, details }) {
  await pool.query(
    `INSERT INTO audit_log (actor, action, target, details) VALUES ($1,$2,$3,$4)`,
    [actor, action, target||null, details ? JSON.stringify(details) : null]
  );
}

export async function getAuditLog({ limit=200, actor='', action='', search='', from='', to='' }={}) {
  const conditions = [];
  const params = [];
  if (actor)  { params.push(`%${actor}%`);  conditions.push(`actor ILIKE $${params.length}`); }
  if (action) { params.push(action);         conditions.push(`action = $${params.length}`); }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(actor ILIKE $${params.length} OR action ILIKE $${params.length} OR target ILIKE $${params.length})`);
  }
  if (from) { params.push(from);              conditions.push(`created_at >= $${params.length}`); }
  if (to)   { params.push(to + ' 23:59:59'); conditions.push(`created_at <= $${params.length}`); }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  params.push(limit);
  const { rows } = await pool.query(
    `SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT $${params.length}`, params
  );
  return rows;
}

export async function getAuditActions() {
  const { rows } = await pool.query(
    `SELECT DISTINCT action, COUNT(*) as count FROM audit_log GROUP BY action ORDER BY count DESC`
  );
  return rows;
}

// ═══════════════════════════════════════════════════
// CASES (OR Scheduling)
// ═══════════════════════════════════════════════════

export async function getCases({ date='', hospitalId='', surgeonId='', status='' }={}) {
  const conditions = [];
  const params = [];
  if (date)       { params.push(date);       conditions.push(`procedure_date = $${params.length}`); }
  if (hospitalId) { params.push(hospitalId); conditions.push(`hospital_id = $${params.length}`); }
  if (surgeonId)  { params.push(surgeonId);  conditions.push(`surgeon_id = $${params.length}`); }
  if (status)     { params.push(status);     conditions.push(`status = $${params.length}`); }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const { rows } = await pool.query(
    `SELECT * FROM cases ${where} ORDER BY procedure_date, procedure_time NULLS LAST, created_at`, params
  );
  return rows;
}

export async function getCaseById(caseId) {
  const { rows } = await pool.query('SELECT * FROM cases WHERE case_id = $1', [caseId]);
  return rows[0] || null;
}

export async function createCase({ caseId, procedureDate, procedureTime, orRoom, hospitalId,
  surgeonId, procedureType, deviceCategory, requiredDevices, patientMrn, notes, createdBy }) {
  const { rows } = await pool.query(
    `INSERT INTO cases (case_id, procedure_date, procedure_time, or_room, hospital_id,
     surgeon_id, procedure_type, device_category, required_devices, patient_mrn, notes, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [caseId, procedureDate, procedureTime||null, orRoom||null, hospitalId,
     surgeonId||null, procedureType||null, deviceCategory||null,
     JSON.stringify(requiredDevices||[]), patientMrn||null, notes||null, createdBy]
  );
  return rows[0];
}

export async function updateCaseStatus(caseId, status) {
  const { rows } = await pool.query(
    `UPDATE cases SET status = $1, updated_at = NOW() WHERE case_id = $2 RETURNING *`,
    [status, caseId]
  );
  return rows[0] || null;
}

export async function linkImplantToCase(caseId, implantId) {
  const { rows } = await pool.query(
    `UPDATE cases
     SET implant_ids = array_append(implant_ids, $1),
         status = CASE WHEN status = 'scheduled' THEN 'in_progress' ELSE status END,
         updated_at = NOW()
     WHERE case_id = $2 AND NOT ($1 = ANY(implant_ids))
     RETURNING *`,
    [implantId, caseId]
  );
  return rows[0] || null;
}

// ═══════════════════════════════════════════════════
// REP VISITS
// ═══════════════════════════════════════════════════

export async function getRepVisits({ repUsername='', hospitalId='', status='' }={}) {
  const conditions = [];
  const params = [];
  if (repUsername) { params.push(repUsername); conditions.push('rep_username = $' + params.length); }
  if (hospitalId)  { params.push(hospitalId);  conditions.push('hospital_id = $'  + params.length); }
  if (status)      { params.push(status);       conditions.push('status = $'       + params.length); }
  const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';
  const { rows } = await pool.query(
    `SELECT * FROM rep_visits ${where} ORDER BY visit_date DESC, visit_time DESC NULLS LAST`, params
  );
  return rows;
}

export async function createRepVisit({ visitId, repUsername, hospitalId, visitDate,
  visitTime, purpose, caseId, contactName, notes }) {
  const { rows } = await pool.query(
    `INSERT INTO rep_visits (visit_id, rep_username, hospital_id, visit_date, visit_time,
     purpose, case_id, contact_name, notes)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [visitId, repUsername, hospitalId, visitDate, visitTime||null,
     purpose||null, caseId||null, contactName||null, notes||null]
  );
  return rows[0];
}

export async function updateRepVisitStatus(visitId, status) {
  const extra = status === 'checked_in' ? ', checked_in_at = NOW()'
              : status === 'completed'  ? ', completed_at = NOW()' : '';
  const { rows } = await pool.query(
    `UPDATE rep_visits SET status = $1, updated_at = NOW()${extra} WHERE visit_id = $2 RETURNING *`,
    [status, visitId]
  );
  return rows[0] || null;
}

// ═══════════════════════════════════════════════════
// EMAIL
// ═══════════════════════════════════════════════════

export async function getUsersWithEmail(role, hospitalId) {
  const conditions = ['is_active = true'];
  const params = [];
  if (role)       { params.push(role);       conditions.push('role = $'        + params.length); }
  if (hospitalId) { params.push(hospitalId); conditions.push('hospital_id = $' + params.length); }
  const { rows } = await pool.query(
    `SELECT username, email, role, hospital_id, organization FROM users
     WHERE ${conditions.join(' AND ')} ORDER BY role, username`, params
  );
  return rows;
}

export async function getIPOfficerEmails(hospitalId) {
  const { rows } = await pool.query(
    `SELECT email FROM users
     WHERE role = 'infection_prevention'
       AND email IS NOT NULL AND email != ''
       AND is_active = true
       AND (hospital_id = $1 OR hospital_id IS NULL OR hospital_id = '')`,
    [hospitalId]
  );
  return rows.map(r => r.email);
}

export async function getEmailLog(limit = 50) {
  const { rows } = await pool.query(
    'SELECT * FROM email_log ORDER BY sent_at DESC LIMIT $1', [limit]
  );
  return rows;
}

export async function setUserEmail(username, email) {
  const { rows } = await pool.query(
    'UPDATE users SET email = $1 WHERE username = $2 RETURNING *', [email, username]
  );
  return rows[0] || null;
}

// ═══════════════════════════════════════════════════
// ORGANIZATION HELPERS
// ═══════════════════════════════════════════════════

export async function getOrganizationByUsername(username) {
  const { rows } = await pool.query(
    `SELECT o.* FROM organizations o
     JOIN users u ON LOWER(u.organization) = LOWER(o.name)
     WHERE u.username = $1 AND o.active = true LIMIT 1`,
    [username]
  );
  return rows[0] || null;
}
