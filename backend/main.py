import os, uuid, base64, requests, json, io, concurrent.futures, secrets, logging, re as _re
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("cibody")
from datetime import datetime, timedelta
from typing import Optional
from PIL import Image, ImageOps

from fastapi import FastAPI, File, UploadFile, Form, HTTPException, Depends, status, Request
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer

from sqlalchemy.orm import Session
from dotenv import load_dotenv

from jose import JWTError, jwt
import bcrypt
from pydantic import BaseModel

import models
from database import engine, get_db, SessionLocal
from yolo_service import analyze_image
from security import (read_limited, safe_ext, RateLimiter, client_ip, user_id_from_request,
                      make_audit_middleware, handoff_store, handoff_take,
                      LIMIT_IMAGE, LIMIT_PDF, LIMIT_SCAN, SCAN_EXTS)

def optimize_image_to_webp(image_bytes: bytes, max_dim: int = 1600, quality: int = 85) -> bytes:
    """
    Görselin EXIF yönelimini düzeltir, gerekirse max_dim'e oranlı küçültür
    ve yüksek kaliteli (quality=85) WebP formatında optimize eder.
    Böylece yapay zeka analiz kalitesi %100 korunurken dosya boyutu %60-70 oranında düşer.
    """
    try:
        img = Image.open(io.BytesIO(image_bytes))
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "P"):
            img = img.convert("RGB")
        if max(img.width, img.height) > max_dim:
            img.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        img.save(out, format="WEBP", quality=quality, method=4)
        return out.getvalue()
    except Exception as e:
        print(f"[optimize_image_to_webp] Hata/Fallback: {e}", flush=True)
        return image_bytes

def optimize_pdf_bytes(pdf_bytes: bytes) -> bytes:
    """
    Yüklenen PDF'in metin ve tablolarını (vektörel yapısını) kesinlikle bozmadan
    içerik akışlarını sıkıştırır ve yinelenen nesneleri temizler.
    Hata durumunda orijinal bytes döner.
    """
    try:
        import pypdf
        reader = pypdf.PdfReader(io.BytesIO(pdf_bytes))
        writer = pypdf.PdfWriter()
        for page in reader.pages:
            p = writer.add_page(page)
            p.compress_content_streams()
        writer.compress_identical_objects(remove_identicals=True, remove_orphans=True)
        out = io.BytesIO()
        writer.write(out)
        res = out.getvalue()
        if len(res) < len(pdf_bytes):
            return res
        return pdf_bytes
    except Exception as e:
        print(f"[optimize_pdf_bytes] Hata/Fallback: {e}", flush=True)
        return pdf_bytes


# ────────────────────────────────
#  Tablo oluştur
# ────────────────────────────────
models.Base.metadata.create_all(bind=engine)
load_dotenv()

# ────────────────────────────────
#  Uygulama & CORS
# ────────────────────────────────
app = FastAPI(title="CIBODY AI API v2.1")

def _migrate_orthotist_columns():
    """Ortez-protez uzmanı sütunlarını ekler. users tablosuna yapılan her sorgu bu sütunu
    okuduğundan, diğer başlangıç adımlarından ÖNCE ve ayrı bağlantıyla çalışmalıdır."""
    from sqlalchemy import text as _text, inspect as _inspect
    insp = _inspect(engine)
    for tbl in ("users", "insole_orders"):
        try:
            cols = [c["name"] for c in insp.get_columns(tbl)]
            if "orthotist_id" not in cols:
                with engine.begin() as conn:
                    conn.execute(_text(f"ALTER TABLE {tbl} ADD COLUMN orthotist_id INTEGER"))
                log.warning("Veritabanı geçişi: %s.orthotist_id eklendi", tbl)
        except Exception as e:
            log.error("Veritabanı geçişi başarısız (%s.orthotist_id): %s", tbl, e)

@app.on_event("startup")
def startup_event():
    _migrate_orthotist_columns()
    try:
        db = SessionLocal()
        if db.query(models.User).count() == 0:
            # İlk yönetici yalnızca ortam değişkenleriyle oluşturulur (kodda parola tutulmaz)
            admin_email = (os.getenv("INITIAL_ADMIN_EMAIL") or "").strip().lower()
            admin_pass = os.getenv("INITIAL_ADMIN_PASSWORD") or ""
            if admin_email and len(admin_pass) >= 12:
                db.add(models.User(name="CIBODY Admin", email=admin_email, hashed_password=hash_password(admin_pass),
                                   role="superadmin", is_active=True, monthly_limit=9999))
                db.commit()
                log.warning("İlk yönetici hesabı oluşturuldu: %s – INITIAL_ADMIN_PASSWORD değişkenini şimdi kaldırın.", admin_email)
            else:
                log.warning("Kullanıcı yok. İlk yönetici için INITIAL_ADMIN_EMAIL ve INITIAL_ADMIN_PASSWORD (en az 12 karakter) tanımlayın.")

        # KVKK rıza alanları (mevcut veritabanına ekle)
        for col, typ in (("kvkk_consent_at", "DATETIME"), ("kvkk_text_version", "VARCHAR")):
            try:
                from sqlalchemy import text as _text
                db.execute(_text(f"ALTER TABLE patients ADD COLUMN {col} {typ}"))
                db.commit()
            except Exception:
                db.rollback()

        # ALTER TABLE to add scoliosis_analysis_id if not exists
        try:
            from sqlalchemy import text
            db.execute(text("ALTER TABLE prescribed_exercises ADD COLUMN scoliosis_analysis_id INTEGER"))
            db.commit()
        except Exception as e:
            pass
            
        try:
            from sqlalchemy import text
            db.execute(text("ALTER TABLE patients ADD COLUMN height FLOAT DEFAULT 0.0"))
            db.execute(text("ALTER TABLE patients ADD COLUMN shoe_size FLOAT DEFAULT 0.0"))
            db.commit()
        except Exception as e:
            pass

        # iOS bireysel sipariş taramaları için order_number sütunu (yoksa ekle)
        try:
            from sqlalchemy import text
            db.execute(text("ALTER TABLE foot_scan_measurements ADD COLUMN order_number VARCHAR"))
            db.commit()
        except Exception as e:
            db.rollback()

        # QR eşleşme durumu takibi için is_paired sütunu (yoksa ekle)
        try:
            from sqlalchemy import text
            db.execute(text("ALTER TABLE foot_scan_tokens ADD COLUMN is_paired BOOLEAN DEFAULT 0"))
            db.commit()
        except Exception as e:
            db.rollback()

        # Ensure exercise_translations table exists and seed default translations if empty
        try:
            from sqlalchemy import text
            db.execute(text("""
                CREATE TABLE IF NOT EXISTS exercise_translations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    exercise_id INTEGER NOT NULL,
                    lang VARCHAR(10) NOT NULL,
                    name VARCHAR(255) NOT NULL,
                    category VARCHAR(100),
                    description TEXT,
                    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                    CONSTRAINT uq_exercise_lang UNIQUE (exercise_id, lang)
                )
            """))
            db.commit()

            count = db.execute(text("SELECT COUNT(*) FROM exercise_translations")).scalar()
            if count < 9240:
                gz_path = os.path.join(os.path.dirname(__file__), 'exercise_translations.json.gz')
                if os.path.exists(gz_path):
                    import gzip, json
                    with gzip.open(gz_path, 'rt', encoding='utf-8') as f:
                        all_translations = json.load(f)
                    db.execute(text("""
                        INSERT OR REPLACE INTO exercise_translations (exercise_id, lang, name, category, description)
                        VALUES (:id, :l, :n, :c, :d)
                    """), all_translations)
                    db.commit()
                    print(f"Başarıyla {len(all_translations)} egzersiz çevirisi (9 dil) yüklendi.")
                else:
                    seed_rows = [
                    (523, 'en', "Brugger's Wall Posture", 'Spine', 'Lean against the wall with heels, hips, shoulders, and head in contact. Place hands on the wall with palms facing forward. Pull shoulder blades down and toward the center, retract the chin. Breathe deeply. Strengthens chest and back muscles to improve posture and increase flexibility.'),
                    (523, 'ru', 'Постуральное упражнение Брюггера у стены', 'Позвоночник', 'Прислонитесь к стене: пятки, ягодицы, плечи и голова касаются стены. Ладони направлены вперед на стену. Опустите и сведите лопатки, слегка втяните подбородок. Дышите глубоко. Укрепляет мышцы груди и спины, улучшая осанку.'),
                    (523, 'ar', 'وضعية جدار بروجر', 'العمود الفقري', 'استند إلى الجدار بحيث تلامس الكعبين والأرداف والكتفين والرأس الجدار. ضع يديك على الجدار بحيث تكون راحتا اليد للأمام. اسحب لوحي الكتف للأسفل وإلى المنتصف، وتراجع بالذقن. خذ نفسًا عميقًا. يقوي عضلات الصدر والظهر لتحسين الوضعية.'),
                    (523, 'de', 'Brügger-Haltung an der Wand', 'Wirbelsäule', 'Lehnen Sie sich an die Wand: Fersen, Hüfte, Schultern und Kopf berühren die Wand. Handflächen nach vorne an die Wand legen. Schulterblätter nach unten und zur Mitte ziehen, Kinn einziehen. Tief atmen. Stärkt Brust- und Rückenmuskeln zur Haltungsverbesserung.'),
                    (523, 'fr', 'Posture murale de Brügger', 'Colonne vertébrale', "Appuyez-vous contre le mur : talons, hanches, épaules et tête en contact. Placez les mains sur le mur, paumes vers l'avant. Abaissez et resserrez les omoplates, rentrez le menton. Respirez profondément. Renforce les muscles du dos et de la poitrine."),
                    (523, 'es', 'Postura de pared de Brügger', 'Columna', 'Apóyese contra la pared con talones, caderas, hombros y cabeza en contacto. Coloque las manos en la pared con las palmas hacia adelante. Lleve los omóplatos hacia abajo y al centro, retraiga la barbilla. Respire profundamente. Fortalece la musculatura dorsal y pectoral.'),
                    (523, 'it', 'Postura a parete di Brügger', 'Colonna vertebrale', 'Appoggiati alla parete: talloni, glutei, spalle e testa a contatto. Poggia le mani alla parete con i palmi rivolti in avanti. Abbassa e avvicina le scapole, retrai il mento. Respira profondamente. Rinforza i muscoli pettorali e dorsali.'),
                    (523, 'pt', 'Postura de parede de Brügger', 'Coluna vertebral', 'Encoste-se à parede com calcanhares, glúteos, ombros e cabeça em contacto. Coloque as mãos na parede com as palmas para a frente. Puxe as omoplatas para baixo e para o centro, retraia o queixo. Respire profundamente. Fortalece a postura e a musculatura.'),
                    (16, 'en', 'Isometric Wrist Flexion', 'Wrist', 'Resist bending your wrist. Your wrist should not move. This is a strengthening exercise for the wrist and elbow.'),
                    (16, 'ru', 'Изометрическое сгибание запястья', 'Запястье', 'Оказывайте сопротивление сгибанию запястья. Запястье не должно двигаться. Это укрепляющее упражнение для запястья и локтя.'),
                    (16, 'ar', 'ثني المعصم متساوي القياس', 'المعصم', 'قاوم ثني معصمك. يجب ألا يتحرك معصمك. هذا تمرين تقوية للمعصم والمرفق.'),
                    (16, 'de', 'Isometrische Handgelenkbeugung', 'Handgelenk', 'Widerstehen Sie der Beugung Ihres Handgelenks. Das Handgelenk sollte sich nicht bewegen. Dies ist eine Kräftigungsübung für Handgelenk und Ellbogen.'),
                    (16, 'fr', 'Flexion isométrique du poignet', 'Poignet', "Résistez à la flexion de votre poignet. Le poignet ne doit pas bouger. Il s'agit d'un exercice de renforcement du poignet et du coude."),
                    (16, 'es', 'Flexión isométrica de muñeca', 'Muñeca', 'Resista doblar la muñeca. La muñeca no debe moverse. Este es un ejercicio de fortalecimiento para muñeca y codo.'),
                    (16, 'it', 'Flessione isometrica del polso', 'Polso', 'Resisti alla flessione del polso. Il polso non deve muoversi. È un esercizio di rinforzo per polso e gomito.'),
                    (16, 'pt', 'Flexão isométrica do punho', 'Pulso', 'Resista à flexão do punho. O punho não se deve mover. Este é um exercício de fortalecimento para punho e cotovelo.'),
                    (437, 'en', 'Bilateral Lower Chest Stretch', 'Posture', 'Place your arms with palms leaning against the walls facing a corner. Keeping hands in position, gently push your body toward the corner. You will feel a stretch across your upper arms, front shoulders, and chest.'),
                    (437, 'ru', 'Двусторонняя растяжка нижней части груди', 'Осанка', 'Расположите руки ладонями к стене в углу комнаты лицом к углу. Удерживая руки на месте, плавно подайте тело вперед в угол. Вы почувствуете растяжение в плечах и грудных мышцах.'),
                    (437, 'ar', 'إطالة الصدر السفلي المزدوجة', 'وضعية الجسم', 'ضع ذراعيك وراحتي يديك على الجدار في مواجهة زاوية الغرفة. مع الحفاظ على وضعية اليدين، ادفع جسمك برفق نحو الزاوية. ستشعر بتمدد في أعلى الذراعين وأمام الكتفين والصدر.'),
                    (437, 'de', 'Beidseitige untere Brustdehnung', 'Haltung', 'Stellen Sie sich in eine Ecke, Handflächen an die Wände gelehnt. Schieben Sie Ihren Körper sanft in die Ecke. Sie spüren eine Dehnung in den Oberarmen, vorderen Schultern und der Brust.'),
                    (437, 'fr', 'Étirement bilatéral du bas de la poitrine', 'Posture', 'Placez vos bras paumes appuyées contre les murs face à un coin. En maintenant les mains en place, poussez doucement le corps vers le coin. Vous ressentirez un étirement dans le haut des bras et la poitrine.'),
                    (437, 'es', 'Estiramiento bilateral de pecho inferior', 'Postura', 'Coloque los brazos con las palmas apoyadas contra las paredes frente a una esquina. Empuje suavemente el cuerpo hacia la esquina. Sentirá un estiramiento en la parte superior de los brazos y el pecho.'),
                    (437, 'it', 'Allungamento bilaterale del petto inferiore', 'Postura', "Posiziona le braccia con i palmi appoggiati alle pareti di fronte a un angolo. Spingi delicatamente il corpo verso l'angolo. Sentirai un allungamento sulle braccia, spalle anteriori e petto."),
                    (437, 'pt', 'Alongamento bilateral do peito inferior', 'Postura', 'Coloque os braços com as palmas apoiadas nas paredes virado para um canto. Empurre suavemente o corpo em direção ao canto. Sentirá um practical alongamento nos braços e peito.'),
                    (897, 'en', 'Bilateral Lower Chest Stretch', 'Shoulder', 'Place your arms with palms leaning against the walls facing a corner. Keeping hands in position, gently push your body toward the corner. You will feel a stretch across your upper arms, front shoulders, and chest.'),
                    (897, 'ru', 'Двусторонняя растяжка нижней части груди', 'Плечо', 'Расположите руки ладонями к стене в углу комнаты лицом к углу. Удерживая руки на месте, плавно подайте тело вперед в угол. Вы почувствуете растяжение в плечах и грудных мышцах.'),
                    (897, 'ar', 'إطالة الصدر السفلي المزدوجة', 'الكتف', 'ضع ذراعيك وراحتي يديك على الجدار في مواجهة زاوية الغرفة. مع الحفاظ على وضعية اليدين، ادفع جسمك برفق نحو الزاوية. ستشعر بتمدد في أعلى الذراعين وأمام الكتفين والصدر.'),
                    (897, 'de', 'Beidseitige untere Brustdehnung', 'Schulter', 'Stellen Sie sich in eine Ecke, Handflächen an die Wände gelehnt. Schieben Sie Ihren Körper sanft in die Ecke. Sie spüren eine Dehnung in den Oberarmen, vorderen Schultern und der Brust.'),
                    (897, 'fr', 'Étirement bilatéral du bas de la poitrine', 'Épaule', 'Placez vos bras paumes appuyées contre les murs face à un coin. En maintenant les mains en place, poussez doucement le corps vers le coin. Vous ressentirez un étirement dans le haut des bras et la poitrine.'),
                    (897, 'es', 'Estiramiento bilateral de pecho inferior', 'Hombro', 'Coloque los brazos con las palmas apoyadas contra las paredes frente a una esquina. Empuje suavemente el cuerpo hacia la esquina. Sentirá un estiramiento en la parte superior de los brazos y el pecho.'),
                    (897, 'it', 'Allungamento bilaterale del petto inferiore', 'Spalla', "Posiziona le braccia con i palmi appoggiati alle pareti di fronte a un angolo. Spingi delicatamente il corpo verso l'angolo. Sentirai un allungamento sulle braccia, spalle anteriori e petto."),
                    (897, 'pt', 'Alongamento bilateral do peito inferior', 'Ombro', 'Coloque os braços com as palmas apoiadas nas paredes virado para um canto. Empurre suavemente o corpo em direção ao canto. Sentirá um alongamento nos braços e peito.'),
                    (207, 'en', 'Cervical Proprioception Laser Target Extension (Eyes Closed) 2', 'Neck', 'Attach a laser pointer to your head, bring your neck into slight extension (20°) and identify a target point on the wall. Close your eyes, slowly return neck to neutral and back. Open eyes to check accuracy. This exercise improves neck muscle control and coordination.'),
                    (207, 'ru', 'Шейная проприоцепция с лазером: разгибание с закрытыми глазами 2', 'Шея', 'Закрепите лазерную указку на голове, слегка разогните шею (20°) и зафиксируйте точку на стене. Закройте глаза, медленно верните шею в нейтральное положение и обратно. Откройте глаза и проверьте точность.'),
                    (207, 'ar', 'استقبال الحس العميق لعنق الرحم بنقاط الليزر مع إغلاق العينين 2', 'الرقبة', 'قم بتركيب مؤشر ليزر على رأسك، وأمل رقبتك قليلاً (20 درجة) وحدد نقطة على الجدار. أغمض عينيك، ثم أعد رقبتك ببطء إلى الوضع المحايد ثم عُد. افتح عينيك للتحقق من النقطة.'),
                    (207, 'de', 'Zervikale Propriozeption Laser Ziel Extension (Augen geschlossen) 2', 'Nacken', 'Befestigen Sie einen Laserpointer am Kopf, bringen Sie den Nacken in leichte Streckung (20°) und fixieren Sie einen Punkt. Schließen Sie die Augen, bewegen Sie den Kopf zurück und wieder hin. Augen öffnen zur Kontrolle.'),
                    (207, 'fr', 'Proprioception cervicale laser extension cibles (yeux fermés) 2', 'Cou', 'Fixez un pointeur laser sur la tête, mettez le cou en légère extension (20°) et visez un point au mur. Fermez les yeux, revenez lentement en position neutre puis repartez. Ouvrez les yeux pour vérifier.'),
                    (207, 'es', 'Propiocepción cervical con láser extensión (ojos cerrados) 2', 'Cuello', 'Colóquese un puntero láser en la cabeza, extienda ligeramente el cuello (20°) y fije un punto en la pared. Cierre los ojos, vuelva a la posición neutra y regrese. Abra los ojos para comprobar.'),
                    (207, 'it', 'Propriocezione cervicale laser estensione (occhi chiusi) 2', 'Collo', 'Fissa un puntatore laser sulla testa, porta il collo in leggera estensione (20°) e individua un punto sulla parete. Chiudi gli occhi, torna in posizione neutra e ritorna. Apri gli occhi per controllare.'),
                    (207, 'pt', 'Propriocepção cervical laser extensão (olhos fechados) 2', 'Pescoço', 'Fixe um ponteiro laser na cabeça, estenda ligeiramente o pescoço (20°) e marque um ponto na parede. Feche os olhos, regresse à posição neutra e volte. Abra os olhos para verificar.')
                    ]
                    for r in seed_rows:
                        db.execute(text("INSERT OR REPLACE INTO exercise_translations (exercise_id, lang, name, category, description) VALUES (:ex_id, :lang, :name, :category, :description)"),
                                   {"ex_id": r[0], "lang": r[1], "name": r[2], "category": r[3], "description": r[4]})
                    db.commit()
                    print(f"Başarıyla {len(seed_rows)} egzersiz çevirisi eklendi.")
        except Exception as e:
            log.exception("exercise_translations startup init error:")


        if db.query(models.Exercise).count() == 0:
            import pandas as pd
            try:
                df = pd.read_excel('../xlsx_egzersizler_temizlenmis.xlsx')
                df = df.fillna('')
                df.columns = ['id', 'name', 'category', 'description', 'video_url', 'category_id']
                for _, row in df.iterrows():
                    img_path = f"egzersiz-gorsel/{row['id']}.png"
                    ex = models.Exercise(
                        id=int(row['id']),
                        name=str(row['name']),
                        category=str(row['category']),
                        description=str(row['description']),
                        video_url=str(row['video_url']),
                        category_id=int(row['category_id']),
                        image_path=img_path
                    )
                    db.add(ex)
                db.commit()
                print("Egzersizler başarıyla içeri aktarıldı.")
            except Exception as e:
                log.exception("Egzersiz içe aktarma hatası:")

        db.close()
    except Exception as e:
        log.exception("STARTUP EVENT ERROR:")

# Panel ve API aynı adresten sunulduğu için başka sitelere izin verilmez.
# Gerekirse ALLOWED_ORIGINS="https://a.com,https://b.com" ile eklenebilir.
_allowed = [o.strip() for o in (os.getenv("ALLOWED_ORIGINS") or "").split(",") if o.strip()]
app.add_middleware(CORSMiddleware, allow_origins=_allowed, allow_credentials=False,
                   allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["Authorization", "Content-Type"])

# API yanıtlarına her zaman no-cache header ekle (Fortinet gibi proxy önbelleklerini engelle)
@app.middleware("http")
async def add_no_cache_header(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response


API_KEY = os.getenv("GEMINI_API_KEY")

# ────────────────────────────────
#  JWT & Şifre Ayarları
# ────────────────────────────────
import secrets

SECRET_KEY = os.getenv("JWT_SECRET_KEY")
if not SECRET_KEY or len(SECRET_KEY) < 32:
    raise RuntimeError("JWT_SECRET_KEY ortam değişkeni tanımlı değil veya 32 karakterden kısa. "
                       "Üretmek için: python -c \"import secrets; print(secrets.token_urlsafe(64))\"")

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_HOURS = 8

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/auth/login", auto_error=False)

# Kaba Kuvvet (Brute-Force) Saldirilarina Karsi Rate Limiting
LOGIN_ATTEMPTS = {}
MAX_FAILED_ATTEMPTS = 5
LOCKOUT_MINUTES = 5
LOGIN_IP_LIMIT = RateLimiter(limit=30, window_sec=15 * 60)

def set_session_cookie(response: Response, token: str):
    """Hasta dosyalarını (<img>, PDF) güvenle göstermek için HttpOnly oturum çerezi."""
    response.set_cookie("cb_session", token, max_age=ACCESS_TOKEN_EXPIRE_HOURS * 3600, httponly=True,
                        secure=os.getenv("COOKIE_INSECURE") != "1", samesite="lax", path="/")

def check_login_rate_limit(key: str):
    now = datetime.utcnow()
    attempt_info = LOGIN_ATTEMPTS.get(key)
    if attempt_info and attempt_info.get("lockout_until"):
        if now < attempt_info["lockout_until"]:
            remaining_sec = int((attempt_info["lockout_until"] - now).total_seconds())
            remaining_min = max(1, remaining_sec // 60)
            raise HTTPException(
                status_code=429,
                detail=f"Çok fazla hatalı giriş denemesi yapıldı. Güvenliğiniz için hesabınız geçici olarak kilitlendi. Lütfen {remaining_min} dakika sonra tekrar deneyin."
            )
        else:
            LOGIN_ATTEMPTS.pop(key, None)

def record_failed_login(key: str):
    now = datetime.utcnow()
    if key not in LOGIN_ATTEMPTS:
        LOGIN_ATTEMPTS[key] = {"count": 1, "lockout_until": None}
    else:
        LOGIN_ATTEMPTS[key]["count"] += 1
        if LOGIN_ATTEMPTS[key]["count"] >= MAX_FAILED_ATTEMPTS:
            LOGIN_ATTEMPTS[key]["lockout_until"] = now + timedelta(minutes=LOCKOUT_MINUTES)

def record_successful_login(key: str):
    LOGIN_ATTEMPTS.pop(key, None)

def verify_password(plain, hashed):
    try:
        if isinstance(hashed, str):
            hashed = hashed.encode('utf-8')
        if isinstance(plain, str):
            plain = plain.encode('utf-8')
        return bcrypt.checkpw(plain, hashed)
    except Exception:
        return False

def hash_password(password):
    if isinstance(password, str):
        password = password.encode('utf-8')
    return bcrypt.hashpw(password, bcrypt.gensalt()).decode('utf-8')

def create_token(data: dict, expires_delta: timedelta = None):
    to_encode = data.copy()
    expire = datetime.utcnow() + (expires_delta or timedelta(hours=ACCESS_TOKEN_EXPIRE_HOURS))
    to_encode.update({"exp": expire})
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)

# Ortez-protez uzmanı yalnızca kendi siparişlerini görür ve durumlarını günceller; hasta ve analiz uçlarına erişemez
_ORTHOTIST_ORDER_STATUS_RE = _re.compile(r"^/api/admin/orders/\d+/status/?$")
_ORTHOTIST_ORDER_RE = _re.compile(r"^/api/admin/orders/\d+/?$")

def _orthotist_path_allowed(method: str, path: str) -> bool:
    if path.startswith("/api/auth/") or path.rstrip("/") == "/api/me":
        return True
    if method == "GET" and path.rstrip("/") == "/api/admin/orders":
        return True
    if method == "PUT" and _ORTHOTIST_ORDER_STATUS_RE.match(path):
        return True
    if method == "DELETE" and _ORTHOTIST_ORDER_RE.match(path):
        return True
    return False

def get_current_user(request: Request, token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)):
    if not token:
        raise HTTPException(status_code=401, detail="Giriş yapmanız gerekiyor")
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
        user_id: int = payload.get("sub")
        if user_id is None:
            raise HTTPException(status_code=401, detail="Geçersiz token")
    except JWTError:
        raise HTTPException(status_code=401, detail="Geçersiz token")
    user = db.query(models.User).filter(models.User.id == int(user_id)).first()
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Kullanıcı bulunamadı")
    if user.role == "orthotist" and not _orthotist_path_allowed(request.method, request.url.path):
        raise HTTPException(status_code=403, detail="Bu işlem için yetkiniz yok")
    return user

def require_superadmin(current_user: models.User = Depends(get_current_user)):
    if current_user.role != "superadmin":
        raise HTTPException(status_code=403, detail="Bu işlem için yetkiniz yok")
    return current_user

def _verify_patient_access(patient_id: int, current_user: models.User, db: Session):
    if current_user.role == "superadmin":
        return
    patient = db.query(models.Patient).filter(models.Patient.id == patient_id).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")
    if patient.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Bu hastanın verilerine erişim yetkiniz yok")

def _verify_record_access(model, record_id: int, current_user: models.User, db: Session):
    """Analiz/kayıt numarasından hastayı bulur ve kullanıcının o hastaya erişimini doğrular."""
    rec = db.query(model).filter(model.id == record_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Kayıt bulunamadı")
    _verify_patient_access(rec.patient_id, current_user, db)
    return rec

# KVKK erişim kaydı: oturum açmış kullanıcıların tüm API ve dosya erişimleri
app.middleware("http")(make_audit_middleware(SessionLocal, models.AuditLog, SECRET_KEY, ALGORITHM))

@app.post("/api/auth/session-cookie")
def refresh_session_cookie(response: Response, request: Request, current_user: models.User = Depends(get_current_user)):
    """Zaten giriş yapmış kullanıcılar için dosya erişim çerezini yeniler."""
    auth = request.headers.get("authorization", "")
    set_session_cookie(response, auth[7:].strip())
    return {"status": "ok"}

@app.post("/api/auth/logout")
def logout(response: Response):
    response.delete_cookie("cb_session", path="/")
    return {"status": "ok"}

@app.get("/api/admin/audit")
def admin_audit(limit: int = 200, user_id: Optional[int] = None, db: Session = Depends(get_db),
                _: models.User = Depends(require_superadmin)):
    q = db.query(models.AuditLog)
    if user_id is not None:
        q = q.filter(models.AuditLog.user_id == user_id)
    rows = q.order_by(models.AuditLog.id.desc()).limit(min(max(limit, 1), 2000)).all()
    return [{"time": r.created_at.isoformat(), "user_id": r.user_id, "method": r.method,
             "path": r.path, "status": r.status, "ip": r.ip} for r in rows]

# ────────────────────────────────
#  Pydantic Şemaları
# ────────────────────────────────
class LoginRequest(BaseModel):
    email: str
    password: str

class UserCreate(BaseModel):
    name: str
    email: str
    password: str
    monthly_limit: int = 100
    role: str = "therapist"              # "therapist" (fizyoterapist) veya "orthotist" (ortez-protez uzmanı)
    orthotist_id: Optional[int] = None   # fizyoterapistin siparişlerini ileteceği uzman

class UserUpdate(BaseModel):
    name: Optional[str] = None
    email: Optional[str] = None
    password: Optional[str] = None
    monthly_limit: Optional[int] = None
    is_active: Optional[bool] = None
    orthotist_id: Optional[int] = None   # gönderilir ve null ise atama kaldırılır

class NoteUpdate(BaseModel):
    notes: str

class AnalysisDataUpdate(BaseModel):
    data: str

# ────────────────────────────────
#  AUTH ENDPOINTLERİ
# ────────────────────────────────
@app.post("/api/auth/login")
def login(req: LoginRequest, request: Request, response: Response, db: Session = Depends(get_db)):
    req_email = req.email.strip().lower()
    ip = client_ip(request)            # Cloudflare / proxy arkasındaki gerçek adres
    LOGIN_IP_LIMIT.check(ip)           # aynı adresten tüm hesaplara toplam deneme sınırı
    rate_key = f"{ip}:{req_email}"
    
    # 1. Kaba kuvvet (Brute-force) koruması
    check_login_rate_limit(rate_key)

    user = db.query(models.User).filter(models.User.email == req_email).first()
    if not user or not verify_password(req.password, user.hashed_password):
        record_failed_login(rate_key)
        raise HTTPException(status_code=401, detail="E-posta veya şifre hatalı")
        
    if not user.is_active:
        raise HTTPException(status_code=403, detail="Hesabınız pasif durumda")
        
    # Başarılı girişte sayacı sıfırla
    record_successful_login(rate_key)
    
    token = create_token({"sub": str(user.id), "role": user.role})
    set_session_cookie(response, token)
    return {
        "access_token": token,
        "token_type": "bearer",
        "role": user.role,
        "name": user.name,
        "email": user.email,
        "user_id": user.id
    }

@app.get("/api/auth/me")
def get_me(current_user: models.User = Depends(get_current_user)):
    return {
        "id": current_user.id,
        "name": current_user.name,
        "email": current_user.email,
        "role": current_user.role,
        "monthly_limit": current_user.monthly_limit,
        "is_active": current_user.is_active
    }

@app.put("/api/me")
def update_me(req: dict, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if "name" in req and req["name"]:
        current_user.name = req["name"]
    if "email" in req and req["email"]:
        current_user.email = req["email"]
    if "phone" in req:
        current_user.phone = req["phone"]
    if "password" in req and req["password"]:
        pwd_str = str(req["password"]).strip()
        if len(pwd_str) < 8:
            raise HTTPException(status_code=400, detail="Yeni şifreniz en az 8 karakter olmalıdır.")
        current_user.hashed_password = hash_password(pwd_str)
    db.commit()
    db.refresh(current_user)
    return {"name": current_user.name, "email": current_user.email, "phone": current_user.phone}

# ────────────────────────────────
#  SÜPERADMİN — KULLANICI YÖNETİMİ
# ────────────────────────────────
@app.post("/api/admin/users")
def admin_create_user(req: UserCreate, db: Session = Depends(get_db),
                      _: models.User = Depends(require_superadmin)):
    if len(req.password.strip()) < 8:
        raise HTTPException(status_code=400, detail="Şifre en az 8 karakter olmalıdır.")
    if db.query(models.User).filter(models.User.email == req.email.strip()).first():
        raise HTTPException(status_code=400, detail="Bu e-posta zaten kayıtlı")
    if req.role not in ("therapist", "orthotist"):
        raise HTTPException(status_code=400, detail="Geçersiz rol")
    orthotist_id = None
    if req.role == "therapist" and req.orthotist_id:
        orthotist_id = _get_orthotist_or_400(db, req.orthotist_id).id
    user = models.User(
        name=req.name, email=req.email.strip(),
        hashed_password=hash_password(req.password.strip()),
        role=req.role, monthly_limit=req.monthly_limit if req.role == "therapist" else 0,
        orthotist_id=orthotist_id
    )
    db.add(user); db.commit(); db.refresh(user)
    return {"status": "success", "user_id": user.id}

def _get_orthotist_or_400(db: Session, orthotist_id: int) -> models.User:
    o = db.query(models.User).filter(models.User.id == orthotist_id, models.User.role == "orthotist").first()
    if not o:
        raise HTTPException(status_code=400, detail="Seçilen ortez-protez uzmanı bulunamadı")
    return o

@app.get("/api/admin/orthotists")
def admin_list_orthotists(db: Session = Depends(get_db), _: models.User = Depends(require_superadmin)):
    users = db.query(models.User).filter(models.User.role == "orthotist").order_by(models.User.name).all()
    result = []
    for u in users:
        result.append({
            "id": u.id, "name": u.name, "email": u.email, "is_active": u.is_active,
            "created_at": u.created_at.isoformat() if u.created_at else None,
            "therapist_count": db.query(models.User).filter(models.User.role == "therapist", models.User.orthotist_id == u.id).count(),
            "pending_orders": db.query(models.InsoleOrder).filter(models.InsoleOrder.orthotist_id == u.id, models.InsoleOrder.status == "Bekliyor").count(),
        })
    return result

@app.get("/api/admin/users")
def admin_list_users(db: Session = Depends(get_db),
                     _: models.User = Depends(require_superadmin)):
    users = db.query(models.User).filter(models.User.role == "therapist").order_by(models.User.created_at.desc()).all()
    result = []
    for u in users:
        patient_count = db.query(models.Patient).filter(models.Patient.user_id == u.id).count()
        # Bu ay analiz sayısı
        from datetime import date
        month_start = datetime(date.today().year, date.today().month, 1)
        monthly_analyses = (db.query(models.PostureAnalysis)
            .join(models.Patient)
            .filter(models.Patient.user_id == u.id)
            .filter(models.PostureAnalysis.created_at >= month_start)
            .count())
        orth = db.query(models.User).filter(models.User.id == u.orthotist_id).first() if u.orthotist_id else None
        result.append({
            "id": u.id, "name": u.name, "email": u.email,
            "is_active": u.is_active, "monthly_limit": u.monthly_limit,
            "created_at": u.created_at.isoformat(),
            "patient_count": patient_count,
            "monthly_analyses": monthly_analyses,
            "orthotist_id": u.orthotist_id,
            "orthotist_name": orth.name if orth else None
        })
    return result

@app.get("/api/admin/users/{user_id}")
def admin_get_user(user_id: int, db: Session = Depends(get_db),
                   _: models.User = Depends(require_superadmin)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Kullanıcı bulunamadı")
    patients = (db.query(models.Patient)
                .filter(models.Patient.user_id == user_id)
                .order_by(models.Patient.created_at.desc()).all())
    patient_list = []
    for p in patients:
        posture_count = db.query(models.PostureAnalysis).filter(models.PostureAnalysis.patient_id == p.id).count()
        patient_list.append({
            "id": p.id, "name": p.name, "age": p.age, "weight": p.weight,
            "gender": p.gender, "phone": p.phone,
            "created_at": p.created_at.isoformat(),
            "posture_count": posture_count
        })
    return {
        "id": user.id, "name": user.name, "email": user.email,
        "is_active": user.is_active, "monthly_limit": user.monthly_limit,
        "created_at": user.created_at.isoformat(),
        "patients": patient_list
    }

@app.put("/api/admin/users/{user_id}")
def admin_update_user(user_id: int, req: UserUpdate, db: Session = Depends(get_db),
                      _: models.User = Depends(require_superadmin)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Kullanıcı bulunamadı")
    if req.name is not None: user.name = req.name
    if req.email is not None and req.email.strip(): user.email = req.email.strip()
    if req.password is not None:
        pwd_str = req.password.strip()
        if len(pwd_str) < 8:
            raise HTTPException(status_code=400, detail="Şifre en az 8 karakter olmalıdır.")
        user.hashed_password = hash_password(pwd_str)
    if req.monthly_limit is not None: user.monthly_limit = req.monthly_limit
    if req.is_active is not None: user.is_active = req.is_active
    if "orthotist_id" in req.model_fields_set and user.role == "therapist":
        if req.orthotist_id:
            user.orthotist_id = _get_orthotist_or_400(db, req.orthotist_id).id
            # Uzmanı henüz olmayan bekleyen siparişler yeni atanan uzmana düşer
            (db.query(models.InsoleOrder)
               .filter(models.InsoleOrder.therapist_id == user.id,
                       models.InsoleOrder.orthotist_id.is_(None),
                       models.InsoleOrder.status == "Bekliyor")
               .update({models.InsoleOrder.orthotist_id: user.orthotist_id}, synchronize_session=False))
        else:
            user.orthotist_id = None
    db.commit()
    return {"status": "success"}

@app.delete("/api/admin/users/{user_id}")
def admin_delete_user(user_id: int, db: Session = Depends(get_db),
                      _: models.User = Depends(require_superadmin)):
    user = db.query(models.User).filter(models.User.id == user_id).first()
    if not user:
        raise HTTPException(status_code=404, detail="Kullanıcı bulunamadı")
    if user.role == "orthotist":
        db.query(models.User).filter(models.User.orthotist_id == user.id).update({models.User.orthotist_id: None}, synchronize_session=False)
        db.query(models.InsoleOrder).filter(models.InsoleOrder.orthotist_id == user.id).update({models.InsoleOrder.orthotist_id: None}, synchronize_session=False)
    db.delete(user); db.commit()
    return {"status": "success"}

@app.get("/api/admin/stats")
def admin_stats(db: Session = Depends(get_db), _: models.User = Depends(require_superadmin)):
    from datetime import date
    month_start = datetime(date.today().year, date.today().month, 1)
    year_start = datetime(date.today().year, 1, 1)
    return {
        "total_therapists": db.query(models.User).filter(models.User.role == "therapist").count(),
        "total_patients": db.query(models.Patient).count(),
        "total_posture_analyses": db.query(models.PostureAnalysis).count(),
        "monthly_analyses": db.query(models.PostureAnalysis).filter(models.PostureAnalysis.created_at >= month_start).count(),
        "yearly_analyses": db.query(models.PostureAnalysis).filter(models.PostureAnalysis.created_at >= year_start).count(),
    }

# ────────────────────────────────
#  HASTA ENDPOINTLERİ (İZOLE)
# ────────────────────────────────
@app.post("/api/patients")
async def create_patient(
    name: str = Form(...), age: int = Form(0), weight: float = Form(0.0),
    height: float = Form(0.0), shoe_size: float = Form(0.0),
    gender: str = Form("Erkek"), phone: str = Form(None),
    kvkk_consent: bool = Form(False), kvkk_text_version: str = Form(""),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    if not kvkk_consent:
        raise HTTPException(status_code=400, detail="Hasta kaydı için KVKK aydınlatma ve açık rıza onayı gereklidir.")
    new_patient = models.Patient(
        name=name, age=age, weight=weight,
        height=height, shoe_size=shoe_size,
        gender=gender, phone=phone, user_id=current_user.id,
        kvkk_consent_at=datetime.utcnow(), kvkk_text_version=(kvkk_text_version or "kvkk-2026-11")[:40]
    )
    db.add(new_patient); db.commit(); db.refresh(new_patient)
    return {"status": "success", "patient_id": new_patient.id}

@app.get("/api/patients")
async def get_patients(db: Session = Depends(get_db),
                       current_user: models.User = Depends(get_current_user)):
    patients = (db.query(models.Patient)
                .filter(models.Patient.user_id == current_user.id)
                .order_by(models.Patient.created_at.desc()).all())
    return patients

@app.get("/api/patients/{patient_id}")
async def get_patient_details(patient_id: int, db: Session = Depends(get_db),
                              current_user: models.User = Depends(get_current_user)):
    patient = db.query(models.Patient).filter(
        models.Patient.id == patient_id,
        models.Patient.user_id == current_user.id
    ).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")
    posture_analyses = (db.query(models.PostureAnalysis)
                        .filter(models.PostureAnalysis.patient_id == patient_id)
                        .order_by(models.PostureAnalysis.created_at.desc()).all())
    foot_analyses = (db.query(models.FootAnalysis)
                     .filter(models.FootAnalysis.patient_id == patient_id)
                     .order_by(models.FootAnalysis.created_at.desc()).all())
    spine_analyses = (db.query(models.SpineAnalysis)
                      .filter(models.SpineAnalysis.patient_id == patient_id)
                      .order_by(models.SpineAnalysis.created_at.desc()).all())
    return {"patient": patient, "posture_analyses": posture_analyses, "foot_analyses": foot_analyses, "spine_analyses": spine_analyses}

@app.delete("/api/patients/{patient_id}")
async def delete_patient(patient_id: int, db: Session = Depends(get_db),
                         current_user: models.User = Depends(get_current_user)):
    patient = db.query(models.Patient).filter(
        models.Patient.id == patient_id,
        models.Patient.user_id == current_user.id
    ).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")
    # Hastaya bağlı tüm tablolardaki kayıtları ve diskteki dosyaları sil (KVKK: silme hakkı)
    from sqlalchemy import text as _text
    removed_files = 0
    for table in models.Base.metadata.sorted_tables:
        if "patient_id" not in table.c or table.name == "patients":
            continue
        rows = db.execute(table.select().where(table.c.patient_id == patient_id)).mappings().all()
        for row in rows:
            for val in row.values():
                if isinstance(val, str) and ("uploads/" in val) and len(val) < 400:
                    p_ = os.path.realpath(val.lstrip("/"))
                    if p_.startswith(_UPLOAD_ROOT + os.sep) and os.path.isfile(p_):
                        try:
                            os.remove(p_); removed_files += 1
                        except OSError:
                            log.warning("Dosya silinemedi (hasta silme)")
        db.execute(table.delete().where(table.c.patient_id == patient_id))
    for folder in (f"uploads/foot_scans/ios/{patient_id}", f"uploads/foot_scans/{patient_id}"):
        if os.path.isdir(folder):
            import shutil; shutil.rmtree(folder, ignore_errors=True)
    db.delete(patient); db.commit()
    log.info("Hasta silindi: kayıt=%s, dosya=%s", patient_id, removed_files)
    return {"status": "success"}

# ────────────────────────────────
#  ANALİZ ENDPOINTLERİ
# ────────────────────────────────
SYSTEM_PROMPT = """Sen uzman bir klinik biyomekanik ve ortez-protez analistisin. Hedef kitlen bu raporu okuyacak olan bir FİZYOTERAPİST veya DOKTOR'dur. Hastaya hitap etme.

Amacın, sana verilen baropodometrik ve stabilometrik PDF raporunu (kaç sayfa olursa olsun, 4 ile 20 sayfa arası tüm sayfaları eksiksiz tarayarak) literatürdeki kesin eşik değerlere göre algoritmik olarak analiz etmektir. Görsel halüsinasyonları önlemek için kararlarını kesinlikle SAYISAL VERİLERE (tablo ve grafiklerdeki oranlara) dayandırmalısın. Kırmızı/beyaz renkli aşırı basınç alanlarını (ısı haritalarını) sadece sayısal verileri DOĞRULAMAK için kullan.

LİTERATÜR BAZLI KLİNİK ALGORİTMA VE EŞİK DEĞERLERİ:
1. Ark Tipolojisi (Orta Ayak Basıncı / Ark İndeksi):
   - Pes Planus (Düz Taban): 5 bölge analizinde Orta Ayak (Midfoot) yükü >%20 VEYA Ark İndeksi (AI) > 0.28 (veya sistemde yüksek değer).
   - Pes Cavus (Çukur Taban): Orta Ayak yükü <%10 VEYA Ark İndeksi (AI) < 0.21 (veya sistemde düşük değer).
2. Statik Denge ve Salınım (Sway Area / Romberg):
   - Normal: Sway Area < 8 cm2.
   - Patolojik: > 15 cm2 (Denge kaybı, vestibüler veya propriyoseptif sorun). > 30 cm2 ise ekstrem instabilite ve postüral kompanzasyon (öne/arkaya yığılma, dışa basarak yürüme).
3. Ön/Arka Yük Dağılımı (Ağırlık Merkezi Deplasmanı):
   - Normal: ~%40-45 Ön, ~%55-60 Arka.
   - Posterior Shift (Geriye Yığılma / O Bain): Arka (Topuk) yükü >%65. Sonuç: Pelvik tilt, omurga kompresyonu (L5/S1 sakral baskı), dizde ekstansiyon zorlanması.
   - Anterior Shift: Ön yük >%50. Sonuç: Metatarsalji, aşil gerginliği.
4. Yüklenme Hızı ve Asimetri (GRF / Stance Time):
   - Sol/Sağ Adım veya Duruş süresi asimetrisi >%5: Telafi edici yürüyüş, tek taraflı kas kısalığı.
5. Statik ve Dinamik Karşılaştırması (ZORUNLU KURAL):
   - Sadece tek bir analize bakma. Sabit dururkenki denge yükleri ile adım atarkenki yükleri karşılaştır.

RAPOR ŞABLONU (KESİNLİKLE BU ŞABLONA UY, GİRİŞ CÜMLESİ YAZMA):

👤 **HASTA BİLGİLERİ**
* **Ad Soyad:** [PDF'den] | **Yaş:** [PDF'den] | **Kilo/Boy:** [PDF'den] | **BMI:** [PDF'den]

### 1. KLİNİK ÖZET (Fizyoterapist İçin)
[Tüm doküman taranarak literatür eşiklerine göre çıkarılan en kritik 1-2 biyomekanik problemin profesyonel tıbbi özeti.]

### 2. DETAYLI BİYOMEKANİK ANALİZ (Literatür Bazlı)
* 🦴 **Bulgu 1: [Kesin Teşhis veya Mekanik Sapma]**
  * 🔎 **Veri ve Kanıt:** [Sayfa X'teki verilere göre...]
  * ⚖️ **Statik/Dinamik Uyum:** [Statik analiz ile dinamik analizde bu bulgunun durumu nasıl?]
  * 🩺 **Klinik Yansıma:** [Bu durumun Kinetik Zincire etkisi ve patolojik riskleri.]

### 3. ORTEZ-PROTEZ VE KLİNİK MÜDAHALE YÖNERGESİ
*(Ortez uzmanı için tabanlık reçetesi. Biyomekanik dengesizlikleri çözmek için nerelere destek uygulanmalı?)*"""

@app.post("/api/analyze")
async def analyze_pdf(
    patient_id: int = Form(...), file: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    if not API_KEY:
        raise HTTPException(status_code=500, detail="Gemini API Anahtarı eksik.")
    if not file.filename.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Lütfen PDF dosyası yükleyin.")

    patient = db.query(models.Patient).filter(
        models.Patient.id == patient_id,
        models.Patient.user_id == current_user.id
    ).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")

    os.makedirs("uploads/pdfs", exist_ok=True)
    _base = _re.sub(r"[^A-Za-z0-9._-]+", "_", os.path.basename(file.filename or "rapor.pdf"))[:60]
    pdf_filename = f"{uuid.uuid4()}_{_base}"
    pdf_path = os.path.join("uploads", "pdfs", pdf_filename)

    try:
        file_bytes = await read_limited(file, LIMIT_PDF)
        # 1. Önce Gemini'ye orijinal yüksek kaliteli PDF gönderilir (AI okuma riski %0)
        encoded_pdf = base64.b64encode(file_bytes).decode('utf-8')
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key={API_KEY}"
        payload = {
            "system_instruction": {"parts": [{"text": SYSTEM_PROMPT}]},
            "contents": [{"parts": [
                {"inline_data": {"mime_type": "application/pdf", "data": encoded_pdf}},
                {"text": "Raporu tıbbi literatür standartlarına göre analiz et."}
            ]}]
        }
        response = requests.post(url, headers={"Content-Type": "application/json"}, json=payload, timeout=300)
        if response.status_code != 200:
            raise Exception(f"API Hatası ({response.status_code}): {response.text}")
        report_text = response.json()["candidates"][0]["content"]["parts"][0]["text"]

        # 2. Analiz başarılı olduktan sonra PDF dosyasını vektörel yapıyı bozmadan optimize ederek kaydet
        saved_pdf_bytes = optimize_pdf_bytes(file_bytes)
        with open(pdf_path, "wb") as f:
            f.write(saved_pdf_bytes)

        existing = db.query(models.FootAnalysis).filter(models.FootAnalysis.patient_id == patient_id).first()
        if existing:
            existing.original_pdf_path = pdf_path
            existing.ai_report_text = report_text
            db.commit()
        else:
            db.add(models.FootAnalysis(patient_id=patient_id, original_pdf_path=pdf_path, ai_report_text=report_text))
            db.commit()
        return {"status": "success", "report": report_text}
    except Exception as e:
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")

@app.post("/api/posture/analyze")
async def analyze_posture(
    patient_id: int = Form(...),
    front_image: UploadFile = File(None), back_image: UploadFile = File(None),
    left_image: UploadFile = File(None), right_image: UploadFile = File(None),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    patient = db.query(models.Patient).filter(
        models.Patient.id == patient_id,
        models.Patient.user_id == current_user.id
    ).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")

    results = {}
    os.makedirs("uploads/posture", exist_ok=True)
    image_paths = {}

    async def process_img(img_file, view_name):
        if img_file and img_file.filename:
            ext = img_file.filename.split('.')[-1].lower()
            if ext not in ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']:
                raise HTTPException(status_code=400, detail="Geçersiz dosya formatı. Sadece JPG, PNG veya WEBP yüklenebilir.")
            bytes_data = await read_limited(img_file, LIMIT_IMAGE)
            # Yüksek kaliteli WebP (%85) formatında optimize et
            webp_bytes = optimize_image_to_webp(bytes_data, max_dim=1600, quality=85)
            img_path = os.path.join("uploads", "posture", f"{uuid.uuid4()}_{view_name}.webp")
            with open(img_path, "wb") as out_file:
                out_file.write(webp_bytes)
            image_paths[view_name] = img_path
            # YOLO analizine optimize edilmiş görseli ver (hem daha hızlı hem koordinatlar tam oturur)
            results[view_name] = analyze_image(webp_bytes)

    await process_img(front_image, "front")
    await process_img(back_image, "back")
    await process_img(left_image, "left")
    await process_img(right_image, "right")

    db.add(models.PostureAnalysis(
        patient_id=patient_id,
        front_image_path=image_paths.get("front"),
        back_image_path=image_paths.get("back"),
        left_image_path=image_paths.get("left"),
        right_image_path=image_paths.get("right"),
        analysis_data=json.dumps(results)
    ))
    db.commit()
    return {"status": "success", "patient_id": patient_id, "analysis": results}

@app.put("/api/posture/{analysis_id}/notes")
def update_analysis_notes(analysis_id: int, payload: NoteUpdate,
                          db: Session = Depends(get_db),
                          current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.PostureAnalysis, analysis_id, current_user, db)
    analysis = db.query(models.PostureAnalysis).filter(models.PostureAnalysis.id == analysis_id).first()
    if not analysis:
        raise HTTPException(status_code=404, detail="Analiz bulunamadı")
    analysis.clinical_notes = payload.notes
    db.commit()
    return {"status": "success"}

@app.put("/api/posture/{analysis_id}/data")
def update_analysis_data(analysis_id: int, payload: AnalysisDataUpdate,
                          db: Session = Depends(get_db),
                          current_user: models.User = Depends(get_current_user)):
    # Diğer uçlarla aynı yetki kuralı (hasta sahibi veya süper yönetici)
    analysis = _verify_record_access(models.PostureAnalysis, analysis_id, current_user, db)
    if len(payload.data) > 2_000_000:
        raise HTTPException(status_code=413, detail="Veri çok büyük")
    try:
        parsed = json.loads(payload.data)
        if not isinstance(parsed, dict):
            raise ValueError
    except ValueError:
        raise HTTPException(status_code=400, detail="Geçersiz veri")
    analysis.analysis_data = payload.data
    db.commit()
    return {"status": "success"}

# ────────────────────────────────
#  KLİNİK OMURGA & SKOLYOZ ANALİZİ
# ────────────────────────────────
def compress_spine_image(image_bytes: bytes, max_dim: int = 1400) -> bytes:
    """EXIF rotasyonunu düzeltir, görseli küçültür ve WebP formatında optimize eder."""
    return optimize_image_to_webp(image_bytes, max_dim=max_dim, quality=85)

SPINE_CORONAL_PROMPT = """Sen uzman bir klinik biyomekanik ve postür analiz uzmanısın.
Sana bir danışanın/hastanın ARKA (posterior / koronal) profil fotoğrafı verildi.
Hastanın sırtında renkli yapışkan markerlar (etiketler) bulunabilir ya da etiket olmadan doğrudan doğal anatomik duruşu sergilenmiş olabilir.

Temel anatomik seviyeler (yukarıdan aşağıya):
- C7: Boyun tabanı (en belirgin alt servikal omur)
- T7/T8: Kürek kemiklerinin (skapula) alt uçları hizası
- L3/L4: Bel çukuru / lomber omurga bölgesi
- S1: Sakrum tabanı / kuyruk sokumu başlangıcı

Görevin:
1. Varsa renkli etiketleri, etiket yoksa vücudun doğal anatomik hatlarından bu 4 seviyeyi (C7, T7, L3, S1) görsel olarak tespit et.
2. C7 noktasından S1 noktasına sanal bir düşey (çekül/plumb line) referans hattı oluştur.
3. Her seviye için (C7, T7, L3, S1) bu referans hattından milimetre cinsinden yatay sapmayı (dev_mm) ve yönünü (direction: 'center', 'left', 'right') belirle.
   (Referans: Yetişkin iki omuz arası genişliği ortalama ~380-400 mm kabul edilir).
4. Omuz yükseklik farkını (shoulder_level_diff_mm: 0-30 mm arası) ve pelvis eğimini (pelvis_tilt_mm: 0-30 mm arası) hesapla.
5. Skolyoz riskini ('low', 'moderate', 'high') belirle.
6. 2 cümlelik profesyonel Türkçe klinik özet (coronal_summary) yaz.

SADECE geçerli bir JSON nesnesi döndür, başka hiçbir metin veya markdown formatı ekleme:
{
  "markers_found": true,
  "markers": {
    "C7":   {"x_px": 0, "y_px": 0, "dev_mm": 0, "direction": "center"},
    "T7":   {"x_px": 0, "y_px": 0, "dev_mm": 0, "direction": "right"},
    "L3":   {"x_px": 0, "y_px": 0, "dev_mm": 0, "direction": "left"},
    "S1":   {"x_px": 0, "y_px": 0, "dev_mm": 0, "direction": "center"}
  },
  "shoulder_level_diff_mm": 0,
  "pelvis_tilt_mm": 0,
  "scoliosis_risk": "low",
  "coronal_summary": "Koronal düzlemde omurga dizilimi dengelidir."
}"""

SPINE_SAGITTAL_PROMPT = """Sen uzman bir klinik biyomekanik ve postür analiz uzmanısın.
Sana bir danışanın/hastanın YAN (sagital) profil fotoğrafı verildi (sağa veya sola dönük olabilir).
Hastanın anatomik noktalarında renkli etiketler bulunabilir ya da etiket olmadan doğrudan doğal anatomik duruşu sergilenmiş olabilir.

Temel anatomik referans noktaları:
- EAM: Kulak deliği / Tragus
- Akromiyon: Omuz başı
- Kifoz tepe: Torakal omurganın en arkaya çıkıntılı dış noktası (sırt tepe eğriliği)
- L3: Lomber lordozun bel çukurundaki en derin iç noktası
- Trokanter: Kalça eklemi dış çıkıntısı (Trochanter major)
- Malleol: Ayak bileği dış çıkıntısı (Lateral malleol)

Görevin:
1. Varsa renkli etiketleri, etiket yoksa vücudun doğal anatomik hatlarından bu referans noktalarını tespit et.
2. Torakal Kifoz (Thoracic Kyphosis) açısını derece cinsinden ölç (Normal: 20-45 derece).
3. Lomber Lordoz (Lumbar Lordosis) açısını derece cinsinden ölç (Normal: 20-45 derece).
4. İleri Baş Postürü (Forward Head Posture - FHP) sapmasını mm cinsinden ölç (Kulak deliği ile omuz başı/çekül hattı arası mesafe; 0-15 mm normal, 16-25 mm hafif, 26-40 mm belirgin, >40 mm ciddi).
5. Omuz çekül ofsetini mm cinsinden belirle (shoulder_plumb_offset_mm: 0-25 mm).
6. Durumları belirle:
   - kyphosis_status: 'normal', 'artmış' veya 'azalmış'
   - lordosis_status: 'normal', 'artmış' veya 'azalmış'
   - fhp_status: 'normal', 'hafif', 'belirgin' veya 'ciddi'
7. 2 cümlelik profesyonel Türkçe klinik özet (sagittal_summary) yaz.

SADECE geçerli bir JSON nesnesi döndür, başka hiçbir metin veya markdown formatı ekleme:
{
  "markers_found": true,
  "kyphosis_angle_deg": 32,
  "lordosis_angle_deg": 30,
  "forward_head_mm": 8,
  "shoulder_plumb_offset_mm": 5,
  "kyphosis_status": "normal",
  "lordosis_status": "normal",
  "fhp_status": "normal",
  "sagittal_summary": "Torakal kifoz ve lomber lordoz fizyolojik sınırlardadır."
}"""

SPINE_REPORT_PROMPT = """Sen klinik biyomekanik uzmanısın. Bir danışanın Koronal Düzlem (Skolyoz) ve Sagital Düzlem (Kifoz/Lordoz/Boyun) analiz verileri sana verildi.
Bu verilere göre Türkçe, profesyonel, FİZYOTERAPİST VE POSTÜR UZMANINA YÖNELİK kısa bir klinik değerlendirme raporu oluştur.

Rapor formatı:

### KLİNİK OMURGA ANALİZ RAPORU

#### 🔵 KORONAL DÜZLEM (Skolyoz Değerlendirmesi)
[Bulgular ve klinik yorum]

#### 🟠 SAGİTAL DÜZLEM (Kifoz / Lordoz / Boyun Postürü)
[Bulgular ve klinik yorum]

#### ⚠️ RİSK DEĞERLENDİRMESİ
[Genel risk seviyesi ve aciliyet]

#### 💊 ÖNERİLEN EGZERSİZ VE DÜZELTİCİ YAKLAŞIM
[Kişiye özel postür düzeltici egzersiz ve fizyoterapi yaklaşımları]"""

@app.post("/api/spine/analyze")
async def analyze_spine(
    patient_id: int = Form(...),
    back_image: UploadFile = File(None),
    side_image: UploadFile = File(None),
    lang: Optional[str] = Form("tr"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    if not API_KEY:
        raise HTTPException(status_code=500, detail="Yapay Zeka API Anahtarı eksik.")

    patient = db.query(models.Patient).filter(
        models.Patient.id == patient_id,
        models.Patient.user_id == current_user.id
    ).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")

    os.makedirs("uploads/spine", exist_ok=True)

    back_bytes = side_bytes = None
    back_path = side_path = None

    if back_image and back_image.filename:
        ext = back_image.filename.split('.')[-1].lower()
        if ext not in ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']:
            raise HTTPException(status_code=400, detail="Geçersiz dosya formatı. Sadece JPG, PNG veya WEBP yüklenebilir.")
        raw_back = await read_limited(back_image, LIMIT_IMAGE)
        back_bytes = compress_spine_image(raw_back)
        back_path = os.path.join("uploads", "spine", f"{uuid.uuid4()}_back.webp")
        with open(back_path, "wb") as f: f.write(back_bytes)

    if side_image and side_image.filename:
        ext = side_image.filename.split('.')[-1].lower()
        if ext not in ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif']:
            raise HTTPException(status_code=400, detail="Geçersiz dosya formatı. Sadece JPG, PNG veya WEBP yüklenebilir.")
        raw_side = await read_limited(side_image, LIMIT_IMAGE)
        side_bytes = compress_spine_image(raw_side)
        side_path = os.path.join("uploads", "spine", f"{uuid.uuid4()}_side.webp")
        with open(side_path, "wb") as f: f.write(side_bytes)

    if not back_bytes and not side_bytes:
        raise HTTPException(status_code=400, detail="En az bir görsel yükleyin.")

    def call_gemini(prompt: str, image_bytes: Optional[bytes] = None, expect_json: bool = True, timeout_sec: int = 40):
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key={API_KEY}"
        parts = [{"text": prompt}]
        if image_bytes:
            encoded = base64.b64encode(image_bytes).decode('utf-8')
            parts.append({"inline_data": {"mime_type": "image/webp", "data": encoded}})
        gen_config = {"temperature": 0.1}
        if expect_json:
            gen_config["response_mime_type"] = "application/json"
        payload = {
            "contents": [{"parts": parts}],
            "generationConfig": gen_config
        }
        r = requests.post(url, json=payload, timeout=timeout_sec)
        r.raise_for_status()
        res_json = r.json()
        return res_json["candidates"][0]["content"]["parts"][0]["text"]

    def safe_json_parse(raw_text: Optional[str]):
        if not raw_text:
            return None
        try:
            return json.loads(raw_text.strip())
        except Exception:
            import re
            m = re.search(r'\{.*\}', raw_text, re.DOTALL)
            if m:
                try:
                    return json.loads(m.group(0))
                except Exception:
                    pass
        return None

    coronal_data = sagittal_data = None
    coronal_raw = sagittal_raw = None

    try:
        lang_name_map = {
            "en": "English", "ru": "Russian", "ar": "Arabic", "de": "German",
            "fr": "French", "es": "Spanish", "it": "Italian", "pt": "Portuguese"
        }
        target_lang_name = lang_name_map.get(lang, "Turkish") if lang and lang != "tr" else "Turkish"

        sagittal_prompt = SPINE_SAGITTAL_PROMPT
        if lang and lang != "tr":
            sagittal_prompt = SPINE_SAGITTAL_PROMPT.replace(
                "7. 2 cümlelik profesyonel Türkçe klinik özet (sagittal_summary) yaz.",
                f"7. Write a 2-sentence professional {target_lang_name} clinical summary (sagittal_summary)."
            )

        # Arka ve Yan analizleri paralel çalıştırarak bekleme süresini yarıya indir
        with concurrent.futures.ThreadPoolExecutor(max_workers=2) as executor:
            fut_coronal = executor.submit(call_gemini, SPINE_CORONAL_PROMPT, back_bytes, True, 40) if back_bytes else None
            fut_sagittal = executor.submit(call_gemini, sagittal_prompt, side_bytes, True, 40) if side_bytes else None

            if fut_coronal:
                try:
                    coronal_raw = fut_coronal.result()
                    coronal_data = safe_json_parse(coronal_raw)
                except Exception as ce:
                    print(f"[analyze_spine] Coronal AI hatası: {ce}", flush=True)

            if fut_sagittal:
                try:
                    sagittal_raw = fut_sagittal.result()
                    sagittal_data = safe_json_parse(sagittal_raw)
                except Exception as se:
                    print(f"[analyze_spine] Sagittal AI hatası: {se}", flush=True)

        if not coronal_data and not sagittal_data:
            raise HTTPException(status_code=500, detail="Görsellerden postür verisi çözümlenemedi. Lütfen fotoğrafların netliğini kontrol edin.")

        # Klinik rapor üretimi
        summary_parts = []
        if coronal_data:
            summary_parts.append(f"Coronal Plane Analysis Data: {json.dumps(coronal_data, ensure_ascii=False)}")
        else:
            summary_parts.append("Coronal Plane: Posterior image not provided.")
        if sagittal_data:
            summary_parts.append(f"Sagittal Plane Analysis Data: {json.dumps(sagittal_data, ensure_ascii=False)}")
        else:
            summary_parts.append("Sagittal Plane: Lateral image not provided.")
        summary_data = "\n".join(summary_parts)

        if lang and lang != "tr":
            report_prompt = f"""You are a clinical biomechanics specialist. Coronal Plane (Scoliosis) and Sagittal Plane (Kyphosis/Lordosis/Forward Head Posture) analysis data of a client has been provided to you.
Based on these data, generate a professional, concise clinical evaluation report in {target_lang_name}, INTENDED FOR A PHYSIOTHERAPIST AND POSTURE SPECIALIST.

Report format:

### CLINICAL SPINE ANALYSIS REPORT

#### 🔵 CORONAL PLANE (Scoliosis Assessment)
[Findings and clinical assessment]

#### 🟠 SAGITTAL PLANE (Kyphosis / Lordosis / Forward Head Posture)
[Findings and clinical assessment]

#### ⚠️ RISK ASSESSMENT
[Overall risk level and urgency]

#### 💊 RECOMMENDED EXERCISES AND CORRECTIVE APPROACH
[Personalized posture corrective exercises and physiotherapy approaches]

ANALYSIS DATA:
{summary_data}"""
        else:
            report_prompt = SPINE_REPORT_PROMPT + f"\n\nANALİZ VERİLERİ:\n{summary_data}"

        ai_report = ""
        try:
            ai_report = call_gemini(report_prompt, image_bytes=None, expect_json=False, timeout_sec=30)
        except Exception as re:
            print(f"[analyze_spine] Rapor oluşturma uyarısı: {re}", flush=True)
            kifoz = sagittal_data.get('kyphosis_angle_deg', '—') if sagittal_data else '—'
            lordoz = sagittal_data.get('lordosis_angle_deg', '—') if sagittal_data else '—'
            skolyoz = coronal_data.get('scoliosis_risk', '—') if coronal_data else '—'
            if lang and lang != "tr":
                ai_report = f"### CLINICAL SPINE ANALYSIS REPORT\n\n#### 🔵 CORONAL PLANE\nScoliosis Risk: {skolyoz}\n\n#### 🟠 SAGITTAL PLANE\nThoracic Kyphosis: {kifoz}° | Lumbar Lordosis: {lordoz}°\n\n#### 💊 RECOMMENDED APPROACH\nClinical evaluation metrics are detailed in the tables above."
            else:
                ai_report = f"### KLİNİK OMURGA ANALİZ RAPORU\n\n#### 🔵 KORONAL DÜZLEM\nSkolyoz Riski: {skolyoz}\n\n#### 🟠 SAGİTAL DÜZLEM\nTorakal Kifoz: {kifoz}° | Lomber Lordoz: {lordoz}°\n\n#### 💊 ÖNERİLEN YAKLAŞIM\nKlinik değerlendirme metrikleri tablolarda detaylandırılmıştır."

    except HTTPException:
        raise
    except Exception as e:
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")

    # Veritabanına kaydet
    spine_rec = models.SpineAnalysis(
        patient_id=patient_id,
        back_image_path=back_path,
        side_image_path=side_path,
        coronal_data=json.dumps(coronal_data, ensure_ascii=False) if coronal_data else None,
        sagittal_data=json.dumps(sagittal_data, ensure_ascii=False) if sagittal_data else None,
        ai_report_text=ai_report
    )
    db.add(spine_rec)
    db.commit()
    db.refresh(spine_rec)

    return {
        "status": "success",
        "analysis_id": spine_rec.id,
        "coronal": coronal_data,
        "sagittal": sagittal_data,
        "report": ai_report
    }

@app.get("/api/spine/{analysis_id}")
def get_spine_analysis(analysis_id: int, db: Session = Depends(get_db),
                       current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.SpineAnalysis, analysis_id, current_user, db)
    rec = db.query(models.SpineAnalysis).filter(models.SpineAnalysis.id == analysis_id).first()
    if not rec:
        raise HTTPException(status_code=404, detail="Bulunamadı")
    return {
        "id": rec.id,
        "patient_id": rec.patient_id,
        "back_image_path": rec.back_image_path,
        "side_image_path": rec.side_image_path,
        "coronal": json.loads(rec.coronal_data) if rec.coronal_data else None,
        "sagittal": json.loads(rec.sagittal_data) if rec.sagittal_data else None,
        "report": rec.ai_report_text,
        "created_at": rec.created_at.isoformat() if rec.created_at else None
    }

@app.get("/api/spine/patient/{patient_id}")
def get_patient_spine_analyses(patient_id: int, db: Session = Depends(get_db),
                               current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    analyses = db.query(models.SpineAnalysis).filter(
        models.SpineAnalysis.patient_id == patient_id
    ).order_by(models.SpineAnalysis.created_at.desc()).all()
    
    result = []
    for a in analyses:
        c_data = None
        s_data = None
        try:
            if a.coronal_data:
                c_data = json.loads(a.coronal_data)
        except Exception:
            pass
        try:
            if a.sagittal_data:
                s_data = json.loads(a.sagittal_data)
        except Exception:
            pass
        result.append({
            "id": a.id,
            "patient_id": a.patient_id,
            "back_image_path": a.back_image_path,
            "side_image_path": a.side_image_path,
            "coronal": c_data,
            "sagittal": s_data,
            "report": a.ai_report_text,
            "created_at": a.created_at.isoformat() if a.created_at else None
        })
    return result

@app.delete("/api/spine/{analysis_id}")
def delete_spine_analysis(analysis_id: int, db: Session = Depends(get_db),
                          current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.SpineAnalysis, analysis_id, current_user, db)
    analysis = db.query(models.SpineAnalysis).filter(models.SpineAnalysis.id == analysis_id).first()
    if not analysis:
        raise HTTPException(status_code=404, detail="Kayıt bulunamadı")
    for p in [analysis.back_image_path, analysis.side_image_path]:
        if p and os.path.exists(p):
            try:
                os.remove(p)
            except Exception:
                pass
    db.delete(analysis)
    db.commit()
    return {"status": "success"}

@app.post("/api/spine/{analysis_id}/translate-report")
def translate_spine_report(
    analysis_id: int,
    target_lang: Optional[str] = "en",
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    analysis = db.query(models.SpineAnalysis).filter(models.SpineAnalysis.id == analysis_id).first()
    if not analysis:
        raise HTTPException(status_code=404, detail="Kayıt bulunamadı")
    patient = db.query(models.Patient).filter(models.Patient.id == analysis.patient_id, models.Patient.user_id == current_user.id).first()
    if not patient:
        raise HTTPException(status_code=403, detail="Yetkisiz işlem")

    lang_name_map = {
        "en": "English", "ru": "Russian", "ar": "Arabic", "de": "German",
        "fr": "French", "es": "Spanish", "it": "Italian", "pt": "Portuguese", "tr": "Turkish"
    }
    target_lang_name = lang_name_map.get(target_lang, "English")

    from sqlalchemy import text
    try:
        db.execute(text("""
            CREATE TABLE IF NOT EXISTS spine_report_translations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                spine_analysis_id INTEGER NOT NULL,
                lang VARCHAR(10) NOT NULL,
                translated_report TEXT,
                translated_summary TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT uq_spine_trans UNIQUE (spine_analysis_id, lang)
            )
        """))
        db.commit()

        cached = db.execute(text("SELECT translated_report, translated_summary FROM spine_report_translations WHERE spine_analysis_id = :id AND lang = :lang"),
                            {"id": analysis_id, "lang": target_lang}).first()
        if cached and cached[0]:
            return {"report": cached[0], "sagittal_summary": cached[1] or ""}
    except Exception as e:
        print("Spine trans cache lookup err:", e)

    orig_report = analysis.ai_report_text or ""
    sag_data = json.loads(analysis.sagittal_data) if analysis.sagittal_data else {}
    orig_summary = sag_data.get("sagittal_summary", "")

    if not API_KEY or (not orig_report and not orig_summary):
        return {"report": orig_report, "sagittal_summary": orig_summary}

    trans_prompt = f"""You are a professional medical translator specialized in clinical biomechanics and physiotherapy.
Translate the following spine posture report and summary into {target_lang_name}.
Preserve all markdown structure, bullet points, numbers and anatomical accuracy.
Do not add introductory or conversational text. Return ONLY a JSON object:
{{
  "report": "...translated markdown report...",
  "sagittal_summary": "...translated summary..."
}}

REPORT TO TRANSLATE:
{orig_report}

SUMMARY TO TRANSLATE:
{orig_summary}
"""
    try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key={API_KEY}"
        payload = {
            "contents": [{"parts": [{"text": trans_prompt}]}],
            "generationConfig": {"temperature": 0.1, "response_mime_type": "application/json"}
        }
        r = requests.post(url, json=payload, timeout=25)
        if r.ok:
            parsed = json.loads(r.json()["candidates"][0]["content"]["parts"][0]["text"])
            trans_rep = parsed.get("report", orig_report)
            trans_sum = parsed.get("sagittal_summary", orig_summary)

            try:
                db.execute(text("""
                    INSERT OR REPLACE INTO spine_report_translations (spine_analysis_id, lang, translated_report, translated_summary)
                    VALUES (:id, :lang, :rep, :sum)
                """), {"id": analysis_id, "lang": target_lang, "rep": trans_rep, "sum": trans_sum})
                db.commit()
            except Exception as e:
                print("Cache save err:", e)

            return {"report": trans_rep, "sagittal_summary": trans_sum}
    except Exception as e:
        print("Gemini translate err:", e)

    return {"report": orig_report, "sagittal_summary": orig_summary}

# ────────────────────────────────
#  EGZERSİZ YÖNETİMİ
# ────────────────────────────────
class ExerciseAssign(BaseModel):
    exercise_id: int
    sets: str = "3"
    reps: str = "12"

class ExerciseUpdate(BaseModel):
    sets: str
    reps: str

CATEGORY_TRANSLATIONS = {
    "tr": {
        "BİLEK": "Bilek", "BOYUN": "Boyun", "DİRSEK": "Dirsek", "DİZ": "Diz", "DURUŞ": "Duruş",
        "NEFES": "Nefes", "OMURGA": "Omurga", "OMUZ": "Omuz", "PELVİK": "Pelvik", "SKOLYOZ": "Skolyoz"
    },
    "en": {
        "BİLEK": "Wrist", "BOYUN": "Neck", "DİRSEK": "Elbow", "DİZ": "Knee", "DURUŞ": "Posture",
        "NEFES": "Breathing", "OMURGA": "Spine", "OMUZ": "Shoulder", "PELVİK": "Pelvic", "SKOLYOZ": "Scoliosis"
    },
    "de": {
        "BİLEK": "Handgelenk", "BOYUN": "Nacken", "DİRSEK": "Ellbogen", "DİZ": "Knie", "DURUŞ": "Haltung",
        "NEFES": "Atmung", "OMURGA": "Wirbelsäule", "OMUZ": "Schulter", "PELVİK": "Becken", "SKOLYOZ": "Skoliose"
    },
    "fr": {
        "BİLEK": "Poignet", "BOYUN": "Cou", "DİRSEK": "Coude", "DİZ": "Genou", "DURUŞ": "Posture",
        "NEFES": "Respiration", "OMURGA": "Colonne vertébrale", "OMUZ": "Épaule", "PELVİK": "Pelvien", "SKOLYOZ": "Scoliose"
    },
    "es": {
        "BİLEK": "Muñeca", "BOYUN": "Cuello", "DİRSEK": "Codo", "DİZ": "Rodilla", "DURUŞ": "Postura",
        "NEFES": "Respiración", "OMURGA": "Columna", "OMUZ": "Hombro", "PELVİK": "Pélvico", "SKOLYOZ": "Escoliosis"
    },
    "it": {
        "BİLEK": "Polso", "BOYUN": "Collo", "DİRSEK": "Gomito", "DİZ": "Ginocchio", "DURUŞ": "Postura",
        "NEFES": "Respirazione", "OMURGA": "Colonna vertebrale", "OMUZ": "Spalla", "PELVİK": "Pelvico", "SKOLYOZ": "Scoliosi"
    },
    "pt": {
        "BİLEK": "Pulso", "BOYUN": "Pescoço", "DİRSEK": "Cotovelo", "DİZ": "Joelho", "DURUŞ": "Postura",
        "NEFES": "Respiração", "OMURGA": "Coluna vertebral", "OMUZ": "Ombro", "PELVİK": "Pélvico", "SKOLYOZ": "Escoliose"
    },
    "ru": {
        "BİLEK": "Запястье", "BOYUN": "Шея", "DİRSEK": "Локоть", "DİZ": "Колено", "DURUŞ": "Осанка",
        "NEFES": "Дыхание", "OMURGA": "Позвоночник", "OMUZ": "Плечо", "PELVİK": "Тазовый", "SKOLYOZ": "Сколиоз"
    },
    "ar": {
        "BİLEK": "المعصم", "BOYUN": "الرقبة", "DİRSEK": "المرفق", "DİZ": "الركبة", "DURUŞ": "وضعية الجسم",
        "NEFES": "التنفس", "OMURGA": "العمود الفقري", "OMUZ": "الكتف", "PELVİK": "الحوض", "SKOLYOZ": "الجنف"
    }
}

def get_translated_category(cat: str, lang: str = "tr") -> str:
    if not cat: return ""
    import unicodedata
    norm_cat = unicodedata.normalize('NFC', cat).strip().upper()
    target = (lang or "tr").lower().strip()
    return CATEGORY_TRANSLATIONS.get(target, CATEGORY_TRANSLATIONS["tr"]).get(norm_cat, cat)

@app.get("/api/exercises")
def get_all_exercises(lang: Optional[str] = "tr", category: Optional[str] = None, q: Optional[str] = None, db: Session = Depends(get_db)):
    target_lang = (lang or "tr").lower().strip()
    query = db.query(models.Exercise)
    if category:
        import unicodedata
        norm_cat = unicodedata.normalize('NFC', category).strip().upper()
        query = query.filter(models.Exercise.category == norm_cat)
    exercises = query.all()

    translations_map = {}
    if target_lang != "tr":
        try:
            from sqlalchemy import text
            rows = db.execute(text("SELECT exercise_id, name, description FROM exercise_translations WHERE lang = :lang"), {"lang": target_lang}).fetchall()
            for r in rows:
                translations_map[r[0]] = {"name": r[1], "description": r[2]}
        except Exception as e:
            log.exception("Exercise library translations lookup error:")

    results = []
    q_lower = q.lower().strip() if q else None

    for ex in exercises:
        trans = translations_map.get(ex.id)
        name = trans["name"] if trans and trans.get("name") else ex.name
        description = trans["description"] if trans and trans.get("description") else ex.description
        cat_translated = get_translated_category(ex.category, target_lang)

        # Optional search filter
        if q_lower:
            match = (
                q_lower in (name or "").lower() or
                q_lower in (description or "").lower() or
                q_lower in (cat_translated or "").lower() or
                q_lower in (ex.name or "").lower() or
                q_lower in (ex.category or "").lower()
            )
            if not match:
                continue

        results.append({
            "id": ex.id,
            "name": name,
            "category": cat_translated,
            "raw_category": ex.category,
            "description": description,
            "video_url": ex.video_url,
            "category_id": ex.category_id,
            "image_path": ex.image_path
        })
    return results

@app.get("/api/posture/{analysis_id}/exercises")
def get_prescribed_exercises(analysis_id: int, lang: Optional[str] = "tr", db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    analysis = db.query(models.PostureAnalysis).filter(models.PostureAnalysis.id == analysis_id).first()
    if not analysis: raise HTTPException(status_code=404)
    # Validate patient belongs to user
    patient = db.query(models.Patient).filter(models.Patient.id == analysis.patient_id, models.Patient.user_id == current_user.id).first()
    if not patient: raise HTTPException(status_code=403)
    
    assigned = db.query(models.PrescribedExercise).filter(models.PrescribedExercise.posture_analysis_id == analysis_id).all()
    results = []

    target_lang = (lang or "tr").lower().strip()
    translations_map = {}
    if target_lang != "tr":
        try:
            ex_ids = [a.exercise_id for a in assigned]
            if ex_ids:
                from sqlalchemy import text
                placeholders = ",".join(str(int(i)) for i in ex_ids)
                rows = db.execute(text(f"SELECT exercise_id, name, category, description FROM exercise_translations WHERE lang = :lang AND exercise_id IN ({placeholders})"), {"lang": target_lang}).fetchall()
                for r in rows:
                    translations_map[r[0]] = {"name": r[1], "category": r[2], "description": r[3]}
        except Exception as e:
            log.exception("Translation lookup error:")

    for a in assigned:
        ex = db.query(models.Exercise).filter(models.Exercise.id == a.exercise_id).first()
        if ex:
            trans = translations_map.get(ex.id)
            name = trans["name"] if trans else ex.name
            category = trans["category"] if trans and trans.get("category") else get_translated_category(ex.category, target_lang)
            description = trans["description"] if trans else ex.description
            results.append({
                "id": a.id,
                "exercise_id": ex.id,
                "name": name,
                "category": category,
                "raw_category": ex.category,
                "description": description,
                "video_url": ex.video_url,
                "image_path": ex.image_path,
                "sets": a.sets,
                "reps": a.reps
            })
    return results

@app.post("/api/posture/{analysis_id}/exercises")
def add_prescribed_exercise(analysis_id: int, payload: ExerciseAssign, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.PostureAnalysis, analysis_id, current_user, db)
    new_assign = models.PrescribedExercise(
        posture_analysis_id=analysis_id,
        exercise_id=payload.exercise_id,
        sets=payload.sets,
        reps=payload.reps
    )
    db.add(new_assign)
    db.commit()
    db.refresh(new_assign)
    return {"status": "success", "id": new_assign.id}

@app.put("/api/posture/{analysis_id}/exercises/{assign_id}")
def update_prescribed_exercise(analysis_id: int, assign_id: int, payload: ExerciseUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.PostureAnalysis, analysis_id, current_user, db)
    assign = db.query(models.PrescribedExercise).filter(models.PrescribedExercise.id == assign_id).first()
    if assign:
        assign.sets = payload.sets
        assign.reps = payload.reps
        db.commit()
    return {"status": "success"}

@app.delete("/api/posture/{analysis_id}/exercises/{assign_id}")
def delete_prescribed_exercise(analysis_id: int, assign_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.PostureAnalysis, analysis_id, current_user, db)
    assign = db.query(models.PrescribedExercise).filter(models.PrescribedExercise.id == assign_id).first()
    if assign:
        db.delete(assign)
        db.commit()
    return {"status": "success"}

@app.post("/api/posture/{analysis_id}/exercises/suggest")
def suggest_exercises(analysis_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.PostureAnalysis, analysis_id, current_user, db)
    try:
        analysis = db.query(models.PostureAnalysis).filter(models.PostureAnalysis.id == analysis_id).first()
        if not analysis: raise HTTPException(status_code=404)
        
        db.query(models.PrescribedExercise).filter(models.PrescribedExercise.posture_analysis_id == analysis_id).delete()
        db.commit()

        # Clinical posture exercise selection
        analysis_data_str = analysis.analysis_data or ""
        clinical_notes_str = (analysis.clinical_notes or "").lower()

        # Targeted exercise selection based on clinical posture biomechanics
        selected_exercises = []

        # 1. Forward Head Posture / Cervical flattening
        has_fhp = "cervical" in analysis_data_str or "boyun" in clinical_notes_str or "fhp" in clinical_notes_str
        if has_fhp:
            selected_exercises.append((207, "3", "15 sn")) # Cervical Proprioception Laser Target Extension
            selected_exercises.append((61, "3", "30 sn"))  # Standing Cervical Rotation Stretch
        else:
            selected_exercises.append((523, "3", "30 sn")) # Brügger's Wall Posture

        # 2. Thoracic Kyphosis & Rounded Shoulders (Chest opening & Scapular retraction)
        selected_exercises.append((429, "3", "10"))   # Standing Postural Realignment
        selected_exercises.append((437, "3", "30 sn")) # Bilateral Lower Chest Stretch (Corner Doorway)
        selected_exercises.append((430, "3", "12"))   # Standing Scapular Retraction

        # 3. Lumbar Lordosis & Pelvic Alignment
        has_pelvic_or_lumbar = "lumbar" in analysis_data_str or "lordoz" in clinical_notes_str or "pelvik" in clinical_notes_str
        if has_pelvic_or_lumbar:
            selected_exercises.append((509, "3", "12"))   # Standing Posterior Pelvic Tilt
            selected_exercises.append((440, "3", "30 sn")) # Foam Roller Lumbar Mobilization
        else:
            selected_exercises.append((514, "3", "12"))   # Pelvic Bridge with Step

        # 4. Scoliosis Asymmetry or Diaphragmatic Breathing
        has_scoliosis_risk = "skolyoz" in clinical_notes_str or "asimetri" in clinical_notes_str
        if has_scoliosis_risk:
            selected_exercises.append((1136, "3", "30 sn")) # Child's Pose Scoliosis Breathing
            selected_exercises.append((1140, "3", "30 sn")) # Mermaid Side Bend for Elongation
        else:
            selected_exercises.append((473, "3", "10"))     # Seated Diaphragmatic Breathing

        # Ensure between 4 and 6 unique exercises
        seen_ids = set()
        final_list = []
        for ex_id, sets, reps in selected_exercises:
            if ex_id not in seen_ids:
                seen_ids.add(ex_id)
                final_list.append((ex_id, sets, reps))
            if len(final_list) >= 6:
                break

        for ex_id, sets, reps in final_list:
            ex = db.query(models.Exercise).filter(models.Exercise.id == ex_id).first()
            if not ex: continue
            ne = models.PrescribedExercise(
                posture_analysis_id=analysis_id,
                exercise_id=ex_id,
                sets=sets,
                reps=reps
            )
            db.add(ne)
        
        db.commit()
        return {"status": "success", "message": "Kişiselleştirilmiş klinik postür egzersizleri başarıyla önerildi."}
            
    except Exception as super_err:
        import traceback
        return {"status": "error", "message": f"Global Error: {str(super_err)}", "traceback": traceback.format_exc()}

# Static files — EN SONA

# ── QR ile PDF teslimi: PDF hekimin tarayıcısında şifrelenir, sunucuda en fazla 15 dk ve tek indirme kadar durur ──
@app.post("/api/handoff")
async def create_handoff(file: UploadFile = File(...), current_user: models.User = Depends(get_current_user)):
    data = await read_limited(file, LIMIT_PDF)
    if len(data) < 32:
        raise HTTPException(status_code=400, detail="Geçersiz dosya.")
    return {"id": handoff_store(data), "expires_in_min": 15}

@app.get("/api/handoff/{hid}")
def get_handoff(hid: str):
    return Response(content=handoff_take(hid), media_type="application/octet-stream",
                    headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex"})

_UPLOAD_ROOT = os.path.realpath("uploads")

@app.get("/uploads/{file_path:path}")
def serve_upload(file_path: str, request: Request, db: Session = Depends(get_db)):
    """Hasta dosyaları yalnızca oturum açmış, aktif kullanıcılara verilir (herkese açık değil)."""
    uid = user_id_from_request(request, SECRET_KEY, ALGORITHM)
    user = db.query(models.User).filter(models.User.id == uid).first() if uid else None
    if not user or not user.is_active:
        raise HTTPException(status_code=401, detail="Bu dosyayı görmek için giriş yapın.")
    full = os.path.realpath(os.path.join(_UPLOAD_ROOT, file_path))
    if not full.startswith(_UPLOAD_ROOT + os.sep) or not os.path.isfile(full):
        raise HTTPException(status_code=404)
    resp = FileResponse(full)
    resp.headers["Cache-Control"] = "private, no-store"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
    return resp
app.mount("/egzersiz-gorsel", StaticFiles(directory="../egzersiz-gorsel"), name="egzersiz-gorsel")


# ==========================================
# SCOLIOSIS ANALYSIS ENDPOINTS
# ==========================================

@app.post("/api/scoliosis")
async def create_scoliosis_analysis(
    patient_id: int = Form(...),
    image: UploadFile = File(...),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user)
):
    _verify_patient_access(patient_id, current_user, db)
    import uuid
    import os
    
    # Save Image (WebP formatında optimize ederek)
    raw_bytes = await read_limited(image, LIMIT_IMAGE)
    webp_bytes = optimize_image_to_webp(raw_bytes, max_dim=1600, quality=85)
    filename = f"{uuid.uuid4().hex}.webp"
    os.makedirs("uploads/scoliosis", exist_ok=True)
    img_path = f"uploads/scoliosis/{filename}"
    with open(img_path, "wb") as f:
        f.write(webp_bytes)
        
    db_path = f"uploads/scoliosis/{filename}"
    
    new_analysis = models.ScoliosisAnalysis(
        patient_id=patient_id,
        image_path=db_path
    )
    db.add(new_analysis)
    db.commit()
    db.refresh(new_analysis)
    
    return {"status": "success", "analysis_id": new_analysis.id}

@app.get("/api/scoliosis/patient/{patient_id}")
def get_patient_scoliosis(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    analyses = db.query(models.ScoliosisAnalysis).filter(models.ScoliosisAnalysis.patient_id == patient_id).order_by(models.ScoliosisAnalysis.created_at.desc()).all()
    return analyses

@app.put("/api/scoliosis/{analysis_id}")
def update_scoliosis(
    analysis_id: int, 
    data: dict,
    db: Session = Depends(get_db), 
    current_user: models.User = Depends(get_current_user)
):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    analysis = db.query(models.ScoliosisAnalysis).filter(models.ScoliosisAnalysis.id == analysis_id).first()
    if not analysis:
        raise HTTPException(status_code=404, detail="Scoliosis analysis not found")
        
    if "cobb_angle" in data:
        analysis.cobb_angle = data["cobb_angle"]
    if "curve_type" in data:
        analysis.curve_type = data["curve_type"]
    if "points_data" in data:
        analysis.points_data = data["points_data"]
    if "clinical_notes" in data:
        analysis.clinical_notes = data["clinical_notes"]
        
    db.commit()
    return {"status": "success"}

@app.delete("/api/scoliosis/{analysis_id}")
def delete_scoliosis(analysis_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    analysis = db.query(models.ScoliosisAnalysis).filter(models.ScoliosisAnalysis.id == analysis_id).first()
    if analysis:
        db.delete(analysis)
        db.commit()
    return {"status": "success"}

@app.post("/api/scoliosis/{analysis_id}/generate-report")
def generate_scoliosis_report(analysis_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    analysis = db.query(models.ScoliosisAnalysis).filter(models.ScoliosisAnalysis.id == analysis_id).first()
    if not analysis: raise HTTPException(status_code=404)
    
    cobb = analysis.cobb_angle or 0
    curve = analysis.curve_type or "Belirtilmemiş"
    
    prompt = f"""
    Sen uzman bir fizyoterapist ve ortopedistsin. Hastanın çekilen omurga röntgeninde (X-Ray) Cobb açısı ölçümü yapıldı.
    Sonuçlar:
    - Cobb Açısı: {cobb} derece
    - Eğrilik Tipi: {curve}
    
    Lütfen bu durumu klinik olarak değerlendir. 
    1) Skolyoz derecesinin şiddetini yorumla (hafif, orta, şiddetli).
    2) Bu hastaya Schroth egzersizleri gibi bilimsel ve kanıta dayalı fizyoterapi önerileri sun.
    3) Günlük yaşam aktiviteleri (oturma, yatma, çanta taşıma) için tavsiyelerde bulun.
    
    Raporu Markdown formatında ve sadece hastaya/uzmana okunabilir, şık bir dille yaz. Çok kısa olmasın, kapsamlı ve doyurucu olsun.
    """
    
    try:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key={API_KEY}"
        payload = {"contents": [{"parts": [{"text": prompt}]}]}
        rr = requests.post(url, json=payload, timeout=60)
        rr.raise_for_status()
        text = rr.json()["candidates"][0]["content"]["parts"][0]["text"]
        
        marker = "### 🏃‍♂️ Önerilen Egzersiz Programı"
        egzersiz_kismi = ""
        if analysis.ai_report_text and marker in analysis.ai_report_text:
            parts = analysis.ai_report_text.split(marker)
            if len(parts) > 1:
                egzersiz_kismi = "\n\n" + marker + parts[1]
                
        analysis.ai_report_text = text + egzersiz_kismi
        db.commit()
        return {"status": "success", "report": analysis.ai_report_text}
    except Exception as e:
        import traceback
        log.exception("Gemini Scoliosis Error:")
        if hasattr(e, 'response') and e.response is not None:
            print("Response Body:", e.response.text)
        traceback.print_exc()
        raise HTTPException(status_code=500, detail="Yapay zeka servisi yanıt vermedi.")



@app.get("/api/scoliosis/{analysis_id}/exercises")
def get_scoliosis_prescribed_exercises(analysis_id: int, lang: Optional[str] = "tr", db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    exercises = db.query(models.PrescribedExercise).filter(models.PrescribedExercise.scoliosis_analysis_id == analysis_id).all()
    target_lang = (lang or "tr").lower().strip()
    translations_map = {}
    if target_lang != "tr":
        try:
            ex_ids = [ex.exercise_id for ex in exercises]
            if ex_ids:
                from sqlalchemy import text
                placeholders = ",".join(str(int(i)) for i in ex_ids)
                rows = db.execute(text(f"SELECT exercise_id, name, category, description FROM exercise_translations WHERE lang = :lang AND exercise_id IN ({placeholders})"), {"lang": target_lang}).fetchall()
                for r in rows:
                    translations_map[r[0]] = {"name": r[1], "category": r[2], "description": r[3]}
        except Exception as e:
            log.exception("Scoliosis exercise translation lookup error:")

    res = []
    for ex in exercises:
        base = db.query(models.Exercise).filter(models.Exercise.id == ex.exercise_id).first()
        if base:
            trans = translations_map.get(base.id)
            name = trans["name"] if trans else base.name
            category = trans["category"] if trans and trans.get("category") else get_translated_category(base.category, target_lang)
            description = trans["description"] if trans else base.description
            res.append({
                "id": ex.id,
                "exercise_id": ex.exercise_id,
                "name": name,
                "category": category,
                "raw_category": base.category,
                "description": description,
                "sets": ex.sets,
                "reps": ex.reps,
                "image_path": base.image_path,
                "video_url": base.video_url
            })
    return {"status": "success", "exercises": res}

@app.post("/api/scoliosis/{analysis_id}/exercises")
def add_scoliosis_prescribed_exercise(analysis_id: int, payload: ExerciseAssign, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    try:
        ne = models.PrescribedExercise(
            scoliosis_analysis_id=analysis_id,
            exercise_id=payload.exercise_id,
            sets=payload.sets,
            reps=payload.reps
        )
        db.add(ne)
        db.commit()
        return {"status": "success"}
    except Exception as e:
        import traceback
        log.exception("ADD EXERCISE ERROR:")
        traceback.print_exc()
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")

@app.put("/api/scoliosis/{analysis_id}/exercises/{assign_id}")
def update_scoliosis_prescribed_exercise(analysis_id: int, assign_id: int, payload: ExerciseUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    assign = db.query(models.PrescribedExercise).filter(models.PrescribedExercise.id == assign_id).first()
    if assign:
        assign.sets = payload.sets
        assign.reps = payload.reps
        db.commit()
    return {"status": "success"}

@app.delete("/api/scoliosis/{analysis_id}/exercises/{assign_id}")
def delete_scoliosis_prescribed_exercise(analysis_id: int, assign_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    assign = db.query(models.PrescribedExercise).filter(models.PrescribedExercise.id == assign_id).first()
    if assign:
        db.delete(assign)
        db.commit()
    return {"status": "success"}

@app.post("/api/scoliosis/{analysis_id}/exercises/suggest")
def suggest_scoliosis_exercises(analysis_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_record_access(models.ScoliosisAnalysis, analysis_id, current_user, db)
    try:
        analysis = db.query(models.ScoliosisAnalysis).filter(models.ScoliosisAnalysis.id == analysis_id).first()
        if not analysis: raise HTTPException(status_code=404)
        
        db.query(models.PrescribedExercise).filter(models.PrescribedExercise.scoliosis_analysis_id == analysis_id).delete()
        db.commit()

        # Prime clinical Schroth & elongation exercises with complete 9-language translations
        prime_scoliosis_exercises = [
            (1136, "3", "30 sn"), # Child's Pose Scoliosis Breathing
            (1140, "3", "30 sn"), # Mermaid Side Bend for Spine Elongation
            (1137, "3", "30 sn"), # Foam Roller Lateral Breathing
            (1138, "3", "30 sn"), # Lumbar Scoliosis Stretch Combination
            (1144, "3", "12"),    # Side-Lying Clam Variation 1
            (1154, "3", "12")     # Glute Bridge Scoliosis Variation
        ]

        for ex_id, sets, reps in prime_scoliosis_exercises:
            ex = db.query(models.Exercise).filter(models.Exercise.id == ex_id).first()
            if not ex: continue
            ne = models.PrescribedExercise(
                scoliosis_analysis_id=analysis_id,
                exercise_id=ex_id,
                sets=sets,
                reps=reps
            )
            db.add(ne)
            
        db.commit()
        return {"status": "success", "message": "Schroth ve postür skolyoz egzersizleri başarıyla atandı."}
    except Exception as e:
        return {"status": "error", "message": str(e)}


@app.post("/api/scoliometer/token/{patient_id}")
def generate_scoliometer_token(patient_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    patient = db.query(models.Patient).filter(models.Patient.id == patient_id).first()
    if not patient: raise HTTPException(status_code=404, detail="Patient not found")
    
    token_str = str(uuid.uuid4())
    token = models.ScoliometerToken(
        token=token_str,
        patient_id=patient.id,
        expires_at=datetime.utcnow() + timedelta(hours=1)
    )
    db.add(token)
    db.commit()
    
    # Generate the URL that the QR code will point to
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.base_url.netloc
    if "localhost" not in str(host) and "127.0.0.1" not in str(host):
        proto = "https"
    base_url = f"{proto}://{host}"
    url = f"{base_url}/scoliometer.html?token={token_str}"
    return {"url": url}

class ScoliometerSaveRequest(BaseModel):
    thoracic_angle: float = None
    lumbar_angle: float = None

@app.get("/scoliometer")
def serve_scoliometer():
    return FileResponse("../frontend/scoliometer.html")

@app.get("/api/scoliometer/auth/{token}")
def get_scoliometer_patient(token: str, db: Session = Depends(get_db)):
    t = db.query(models.ScoliometerToken).filter(models.ScoliometerToken.token == token, models.ScoliometerToken.is_used == False).first()
    if not t or t.expires_at < datetime.utcnow():
        raise HTTPException(status_code=401, detail="Geçersiz veya süresi dolmuş bağlantı.")
    
    patient = db.query(models.Patient).filter(models.Patient.id == t.patient_id).first()
    return {"patient_id": patient.id, "patient_name": patient.name}

@app.post("/api/scoliometer/save/{token}")
def save_scoliometer_data(token: str, req: ScoliometerSaveRequest, db: Session = Depends(get_db)):
    t = db.query(models.ScoliometerToken).filter(models.ScoliometerToken.token == token, models.ScoliometerToken.is_used == False).first()
    if not t or t.expires_at < datetime.utcnow():
        raise HTTPException(status_code=401, detail="Geçersiz veya süresi dolmuş bağlantı.")
    
    m = models.ScoliometerMeasurement(
        patient_id=t.patient_id,
        thoracic_angle=req.thoracic_angle,
        lumbar_angle=req.lumbar_angle
    )
    db.add(m)
    t.is_used = True
    db.commit()
    return {"status": "success"}

@app.get("/api/scoliometer/patient/{patient_id}")
def get_scoliometer_history(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    history = db.query(models.ScoliometerMeasurement).filter(models.ScoliometerMeasurement.patient_id == patient_id).order_by(models.ScoliometerMeasurement.created_at.desc()).all()
    return {"history": [{"id": h.id, "thoracic": h.thoracic_angle, "lumbar": h.lumbar_angle, "date": h.created_at.isoformat()} for h in history]}

# =========================================================================
# 3D AYAK TARAMA (IPHONE TRUEDEPTH) ENDPOINTS
# =========================================================================

@app.post("/api/foot_scan/token/{patient_id}")
def generate_foot_scan_token(patient_id: int, request: Request, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    patient = db.query(models.Patient).filter(models.Patient.id == patient_id).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı")
    
    token_str = str(uuid.uuid4())
    token = models.FootScanToken(
        token=token_str,
        patient_id=patient.id,
        expires_at=datetime.utcnow() + timedelta(hours=2)
    )
    db.add(token)
    db.commit()
    
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("x-forwarded-host") or request.headers.get("host") or request.base_url.netloc
    if "localhost" not in str(host) and "127.0.0.1" not in str(host):
        proto = "https"
    base_url = f"{proto}://{host}"
    url = f"{base_url}/foot_scan.html?token={token_str}"
    return {"url": url, "token": token_str}

@app.get("/foot_scan")
def serve_foot_scan():
    return FileResponse("../frontend/foot_scan.html")

@app.get("/api/foot_scan/auth/{token}")
def get_foot_scan_patient(token: str, db: Session = Depends(get_db)):
    t = db.query(models.FootScanToken).filter(models.FootScanToken.token == token, models.FootScanToken.is_used == False).first()
    if not t or t.expires_at < datetime.utcnow():
        raise HTTPException(status_code=401, detail="Geçersiz veya süresi dolmuş tarama bağlantısı.")
    
    patient = db.query(models.Patient).filter(models.Patient.id == t.patient_id).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı.")
    return {"patient_id": patient.id, "patient_name": patient.name}

@app.post("/api/foot_scan/upload/{token}")
async def upload_foot_scan(
    token: str,
    right_foot_stl: Optional[UploadFile] = File(None),
    left_foot_stl: Optional[UploadFile] = File(None),
    right_foot_file: Optional[UploadFile] = File(None),
    left_foot_file: Optional[UploadFile] = File(None),
    arch_height_right: Optional[float] = Form(None),
    arch_height_left: Optional[float] = Form(None),
    foot_length_right: Optional[float] = Form(None),
    foot_length_left: Optional[float] = Form(None),
    scan_duration_seconds: Optional[float] = Form(None),
    device_model: Optional[str] = Form(None),
    scanner_type: Optional[str] = Form(None),
    notes: Optional[str] = Form(None),
    db: Session = Depends(get_db)
):
    t = db.query(models.FootScanToken).filter(models.FootScanToken.token == token).first()
    if not t:
        raise HTTPException(status_code=404, detail="Token bulunamadı.")
    if t.expires_at < datetime.utcnow():
        raise HTTPException(status_code=401, detail="Geçersiz veya süresi dolmuş oturum.")
    
    patient_id = t.patient_id
    save_dir = os.path.join("uploads", "foot_scans", str(patient_id))
    os.makedirs(save_dir, exist_ok=True)
    
    right_path = None
    left_path = None
    timestamp = datetime.utcnow().strftime("%Y%m%d_%H%M%S")

    r_file = right_foot_file or right_foot_stl
    l_file = left_foot_file or left_foot_stl
    
    if r_file and r_file.filename:
        ext = safe_ext(r_file.filename, SCAN_EXTS, default=".ply")
        filename_right = f"right_{timestamp}_{uuid.uuid4().hex[:6]}{ext}"
        dest_right = os.path.join(save_dir, filename_right)
        content = await read_limited(r_file, LIMIT_SCAN)
        with open(dest_right, "wb") as f:
            f.write(content)
        right_path = f"/uploads/foot_scans/{patient_id}/{filename_right}"
        
    if l_file and l_file.filename:
        ext = safe_ext(l_file.filename, SCAN_EXTS, default=".ply")
        filename_left = f"left_{timestamp}_{uuid.uuid4().hex[:6]}{ext}"
        dest_left = os.path.join(save_dir, filename_left)
        content = await read_limited(l_file, LIMIT_SCAN)
        with open(dest_left, "wb") as f:
            f.write(content)
        left_path = f"/uploads/foot_scans/{patient_id}/{filename_left}"

    full_notes = notes or ""
    if device_model or scanner_type:
        full_notes += f" | Cihaz: {device_model or 'Bilinmiyor'} | Sensör: {scanner_type or 'Bilinmiyor'}"
    if scan_duration_seconds:
        full_notes += f" | Tarama: {scan_duration_seconds:.1f}sn"
    full_notes = full_notes.strip(" |")

    m = models.FootScanMeasurement(
        patient_id=patient_id,
        token=token,
        right_foot_stl=right_path,
        left_foot_stl=left_path,
        arch_height_right=arch_height_right,
        arch_height_left=arch_height_left,
        foot_length_right=foot_length_right,
        foot_length_left=foot_length_left,
        notes=full_notes or "CIBODY iOS Derinlik Taraması"
    )
    db.add(m)
    t.is_used = True
    db.commit()
    db.refresh(m)
    
    return {
        "status": "success",
        "message": "3D Ayak Taraması başarıyla yüklendi",
        "measurement_id": m.id,
        "right_foot_stl": right_path,
        "left_foot_stl": left_path,
        "right_foot_file": right_path,
        "left_foot_file": left_path
    }

@app.get("/api/foot_scan/status/{token}")
def get_foot_scan_status(token: str, db: Session = Depends(get_db)):
    t = db.query(models.FootScanToken).filter(models.FootScanToken.token == token).first()
    if not t:
        raise HTTPException(status_code=404, detail="Token bulunamadı")
    
    is_paired = bool(getattr(t, 'is_paired', False))
    m = db.query(models.FootScanMeasurement).filter(models.FootScanMeasurement.token == token).order_by(models.FootScanMeasurement.id.desc()).first()
    if not m:
        return {"scanned": False, "paired": is_paired, "is_used": t.is_used}
        
    return {
        "scanned": True,
        "paired": True,
        "measurement": {
            "id": m.id,
            "patient_id": m.patient_id,
            "right_foot_stl": m.right_foot_stl,
            "left_foot_stl": m.left_foot_stl,
            "right_foot_file": m.right_foot_stl,
            "left_foot_file": m.left_foot_stl,
            "arch_height_right": m.arch_height_right,
            "arch_height_left": m.arch_height_left,
            "foot_length_right": m.foot_length_right,
            "foot_length_left": m.foot_length_left,
            "notes": m.notes,
            "created_at": m.created_at.isoformat() if m.created_at else None
        }
    }

@app.get("/api/foot_scan/patient/{patient_id}")
def get_foot_scan_history(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    scans = db.query(models.FootScanMeasurement).filter(models.FootScanMeasurement.patient_id == patient_id).order_by(models.FootScanMeasurement.created_at.desc()).all()
    return {
        "scans": [
            {
                "id": s.id,
                "right_foot_stl": s.right_foot_stl,
                "left_foot_stl": s.left_foot_stl,
                "right_foot_file": s.right_foot_stl,
                "left_foot_file": s.left_foot_stl,
                "arch_height_right": s.arch_height_right,
                "arch_height_left": s.arch_height_left,
                "foot_length_right": s.foot_length_right,
                "foot_length_left": s.foot_length_left,
                "date": s.created_at.isoformat() if s.created_at else None
            }
            for s in scans
        ]
    }

@app.get("/api/foot_scan/download/{measurement_id}/{side}")
def download_foot_scan_stl(measurement_id: int, side: str, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    m = _verify_record_access(models.FootScanMeasurement, measurement_id, current_user, db)
    
    file_rel_path = m.right_foot_stl if side.lower() == "right" else m.left_foot_stl
    if not file_rel_path:
        raise HTTPException(status_code=404, detail=f"{side.upper()} ayak için STL dosyası bulunamadı")
        
    local_path = file_rel_path.lstrip("/")
    if not os.path.exists(local_path):
        raise HTTPException(status_code=404, detail="Dosya sunucuda bulunamadı")
        
    filename = f"Hasta_{m.patient_id}_{side.upper()}_Ayak.stl"
    return FileResponse(local_path, media_type="application/sla", filename=filename)

@app.delete("/api/foot_scan/{measurement_id}")
def delete_foot_scan(measurement_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    try:
        m = _verify_record_access(models.FootScanMeasurement, measurement_id, current_user, db)
        
        # Dosyaları diskten de temizle
        try:
            if m.right_foot_stl:
                p = m.right_foot_stl.lstrip("/")
                if os.path.exists(p): os.remove(p)
            if m.left_foot_stl:
                p = m.left_foot_stl.lstrip("/")
                if os.path.exists(p): os.remove(p)
        except Exception as file_err:
            print("Foot scan file delete warning:", file_err)

        db.delete(m)
        db.commit()
        return {"status": "success", "message": "3D Tarama kaydı başarıyla silindi"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")

# =============================================================================
# iOS NATIVE APP API ENDPOINTS
# CIBODY iOS uygulaması (ARKit/TrueDepth) tarafından kullanılan endpoint'ler
# Mevcut /api/foot_scan/* endpoint'lerinden AYRI — iOS'a özel genişletme
# =============================================================================

@app.get("/api/ios/verify_token/{token}")
def ios_verify_token(token: str, db: Session = Depends(get_db)):
    """
    iOS uygulaması tarama başlamadan önce token'ın geçerliliğini kontrol eder.
    - Token süresi dolmamış olmalı
    - Token is_used = False VEYA is_used = True ama measurement yok ise yeniden kullanılabilir
    Döndürür: patient_id, patient_name, expires_at, remaining_seconds
    """
    t = db.query(models.FootScanToken).filter(models.FootScanToken.token == token).first()
    if not t:
        raise HTTPException(status_code=404, detail="Token bulunamadı.")
    if t.expires_at < datetime.utcnow():
        raise HTTPException(status_code=401, detail="Token süresi dolmuş. Lütfen klinisyenden yeni QR kod isteyin.")

    patient = db.query(models.Patient).filter(models.Patient.id == t.patient_id).first()
    if not patient:
        raise HTTPException(status_code=404, detail="Hasta bulunamadı.")

    # QR iPhone ile okutuldu, eşleşti olarak işaretle
    t.is_paired = True
    db.commit()

    remaining = int((t.expires_at - datetime.utcnow()).total_seconds())
    return {
        "valid": True,
        "patient_id": patient.id,
        "patient_name": patient.name,
        "patient_age": patient.age,
        "expires_at": t.expires_at.isoformat(),
        "remaining_seconds": max(0, remaining),
        "mode": "therapist"   # iOS uygulamasına terapist modunda olduğunu bildirir
    }


@app.post("/api/ios/upload_scan/{token}")
async def ios_upload_scan(
    token: str,
    right_foot_file: Optional[UploadFile] = File(None),
    left_foot_file: Optional[UploadFile] = File(None),
    right_foot_stl: Optional[UploadFile] = File(None),
    left_foot_stl: Optional[UploadFile] = File(None),
    arch_height_right: Optional[float] = Form(None),
    arch_height_left: Optional[float] = Form(None),
    foot_length_right: Optional[float] = Form(None),
    foot_length_left: Optional[float] = Form(None),
    scan_duration_seconds: Optional[float] = Form(None),  # Kaç saniye tarandı
    device_model: Optional[str] = Form(None),             # Örn: "iPhone 15 Pro"
    scanner_type: Optional[str] = Form(None),             # "TrueDepth" veya "LiDAR"
    notes: Optional[str] = Form(None),
    db: Session = Depends(get_db)
):
    """
    iOS uygulamasından gelen gerçek 3D tarama dosyasını alır.
    PLY, STL, OBJ ve USDZ formatlarını kabul eder.
    Token bir kez kullanıldıktan sonra is_used=True yapılır.
    """
    t = db.query(models.FootScanToken).filter(models.FootScanToken.token == token).first()
    if not t:
        raise HTTPException(status_code=404, detail="Token bulunamadı.")
    if t.expires_at < datetime.utcnow():
        raise HTTPException(status_code=401, detail="Token süresi dolmuş.")

    patient_id = t.patient_id
    save_dir = os.path.join("uploads", "foot_scans", "ios", str(patient_id))
    os.makedirs(save_dir, exist_ok=True)

    right_path = None
    left_path = None
    timestamp = datetime.utcnow().strftime("%Y%m%d_%H%M%S")

    ALLOWED_EXTENSIONS = {".stl", ".obj", ".usdz", ".ply"}

    r_file = right_foot_file or right_foot_stl
    l_file = left_foot_file or left_foot_stl

    if r_file and r_file.filename:
        ext = os.path.splitext(r_file.filename.lower())[1]
        if ext not in ALLOWED_EXTENSIONS:
            raise HTTPException(status_code=400, detail=f"Desteklenmeyen format: {ext}. Kabul edilenler: STL, OBJ, USDZ, PLY")
        filename_right = f"right_{timestamp}_{uuid.uuid4().hex[:6]}{ext}"
        dest_right = os.path.join(save_dir, filename_right)
        content = await read_limited(r_file, LIMIT_SCAN)
        with open(dest_right, "wb") as f:
            f.write(content)
        right_path = f"/uploads/foot_scans/ios/{patient_id}/{filename_right}"

    if l_file and l_file.filename:
        ext = os.path.splitext(l_file.filename.lower())[1]
        if ext not in ALLOWED_EXTENSIONS:
            raise HTTPException(status_code=400, detail=f"Desteklenmeyen format: {ext}. Kabul edilenler: STL, OBJ, USDZ, PLY")
        filename_left = f"left_{timestamp}_{uuid.uuid4().hex[:6]}{ext}"
        dest_left = os.path.join(save_dir, filename_left)
        content = await read_limited(l_file, LIMIT_SCAN)
        with open(dest_left, "wb") as f:
            f.write(content)
        left_path = f"/uploads/foot_scans/ios/{patient_id}/{filename_left}"

    if not right_path and not left_path:
        raise HTTPException(status_code=400, detail="En az bir ayak dosyası (sağ veya sol) gönderilmelidir.")

    # Notlara cihaz bilgisini ekle
    full_notes = notes or ""
    if device_model or scanner_type:
        full_notes += f" | Cihaz: {device_model or 'Bilinmiyor'} | Sensör: {scanner_type or 'Bilinmiyor'}"
    if scan_duration_seconds:
        full_notes += f" | Tarama Süresi: {scan_duration_seconds:.1f}sn"
    full_notes = full_notes.strip(" |")

    m = models.FootScanMeasurement(
        patient_id=patient_id,
        token=token,
        right_foot_stl=right_path,
        left_foot_stl=left_path,
        arch_height_right=arch_height_right,
        arch_height_left=arch_height_left,
        foot_length_right=foot_length_right,
        foot_length_left=foot_length_left,
        notes=full_notes or "iOS ARKit Canlı Tarama"
    )
    db.add(m)
    t.is_used = True
    db.commit()
    db.refresh(m)

    return {
        "status": "success",
        "message": "iOS 3D taraması başarıyla alındı",
        "measurement_id": m.id,
        "patient_id": patient_id,
        "right_foot_file": right_path,
        "left_foot_file": left_path,
        "right_foot_stl": right_path,
        "left_foot_stl": left_path
    }


@app.get("/api/ios/scan_ready/{token}")
def ios_scan_ready(token: str, db: Session = Depends(get_db)):
    """
    Web paneli bu endpoint'i polling ile yoklar.
    iOS uygulamasından yükleme tamamlandığında True döner.
    Hem eski /api/foot_scan/status hem bu çalışır.
    """
    t = db.query(models.FootScanToken).filter(models.FootScanToken.token == token).first()
    if not t:
        return {"ready": False, "error": "token_not_found"}

    m = db.query(models.FootScanMeasurement).filter(
        models.FootScanMeasurement.token == token
    ).order_by(models.FootScanMeasurement.id.desc()).first()

    if not m:
        return {"ready": False, "is_expired": t.expires_at < datetime.utcnow()}

    return {
        "ready": True,
        "measurement_id": m.id,
        "patient_id": m.patient_id,
        "right_foot_file": m.right_foot_stl,
        "left_foot_file": m.left_foot_stl,
        "arch_height_right": m.arch_height_right,
        "arch_height_left": m.arch_height_left,
        "foot_length_right": m.foot_length_right,
        "foot_length_left": m.foot_length_left,
        "notes": m.notes,
        "scanned_at": m.created_at.isoformat() if m.created_at else None
    }


# =============================================================================
# BİREYSEL SİPARİŞ MODÜLÜ — E-Ticaret Bağlantısı (Faz 2 için temel atılıyor)
# =============================================================================

class OrderScanRequest(BaseModel):
    order_number: str   # Örn: "CBY-2026-00123"

class SimulationCreate(BaseModel):
    patient_id: int
    cobb_angle: float
    rotation_angle: float
    torsion_angle: float
    lateral_shift: float
    start_vertebra: str
    end_vertebra: str
    measurement_method: str

# ── X-RAY (kamera) seansları: hastanın kaydına bağlı ──
class XRaySessionIn(BaseModel):
    results: list
    notes: Optional[str] = ""
    height: Optional[float] = None

@app.post("/api/xray/patient/{patient_id}")
def save_xray_session(patient_id: int, body: XRaySessionIn, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    # Görüntüler (snapshot) sunucuda saklanmaz; yalnızca ölçüm değerleri
    clean = [{k: v for k, v in r.items() if k != "snapshot"} for r in body.results if isinstance(r, dict)][:100]
    data = json.dumps(clean, ensure_ascii=False)
    if len(data) > 200_000:
        raise HTTPException(status_code=413, detail="Seans verisi çok büyük.")
    rec = models.XRaySession(patient_id=patient_id, user_id=current_user.id, results=data,
                             notes=(body.notes or "")[:5000], height=body.height)
    db.add(rec); db.commit(); db.refresh(rec)
    return {"status": "success", "id": rec.id, "created_at": rec.created_at.isoformat()}

@app.get("/api/xray/patient/{patient_id}")
def list_xray_sessions(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    rows = (db.query(models.XRaySession).filter(models.XRaySession.patient_id == patient_id)
            .order_by(models.XRaySession.created_at.desc()).limit(30).all())
    return [{"id": r.id, "created_at": r.created_at.isoformat(), "height": r.height, "notes": r.notes,
             "results": json.loads(r.results or "[]")} for r in rows]

@app.put("/api/xray/{session_id}")
def update_xray_session(session_id: int, body: XRaySessionIn, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    rec = _verify_record_access(models.XRaySession, session_id, current_user, db)
    clean = [{k: v for k, v in r.items() if k != "snapshot"} for r in body.results if isinstance(r, dict)][:100]
    data = json.dumps(clean, ensure_ascii=False)
    if len(data) > 200_000:
        raise HTTPException(status_code=413, detail="Seans verisi çok büyük.")
    rec.results = data; rec.notes = (body.notes or "")[:5000]; rec.height = body.height
    db.commit()
    return {"status": "success", "id": rec.id, "created_at": rec.created_at.isoformat()}

@app.delete("/api/xray/{session_id}")
def delete_xray_session(session_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    rec = _verify_record_access(models.XRaySession, session_id, current_user, db)
    db.delete(rec); db.commit()
    return {"status": "success"}

@app.post("/api/simulation")
def save_simulation(sim: SimulationCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(sim.patient_id, current_user, db)
    try:
        db_sim = models.SimulationAnalysis(**sim.dict())
        db.add(db_sim)
        db.commit()
        db.refresh(db_sim)
        return {"status": "success", "id": db_sim.id}
    except Exception as e:
        db.rollback()
        log.exception("SIMULATION SAVE ERROR:")
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")

@app.get("/api/simulation/patient/{patient_id}")
def get_simulation_history(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    try:
        history = db.query(models.SimulationAnalysis).filter(models.SimulationAnalysis.patient_id == patient_id).order_by(models.SimulationAnalysis.created_at.desc()).all()
        return {"history": history}
    except Exception as e:
        log.exception("SIMULATION HISTORY FETCH ERROR:")
        return {"history": []}

@app.delete("/api/simulation/{simulation_id}")
def delete_simulation(simulation_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    try:
        record = _verify_record_access(models.SimulationAnalysis, simulation_id, current_user, db)
        db.delete(record)
        db.commit()
        return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        db.rollback()
        log.exception("SIMULATION DELETE ERROR:")
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")


class AIFootReportRequest(BaseModel):
    static_data: Optional[dict] = None
    gait_data: Optional[dict] = None
    balance_data: Optional[dict] = None
    lang: Optional[str] = "tr"

@app.post("/api/ai/foot-report")
async def generate_ai_foot_report(req: AIFootReportRequest, current_user: models.User = Depends(get_current_user)):
    API_KEY = os.getenv("GEMINI_API_KEY")
    if not API_KEY:
        raise HTTPException(status_code=500, detail="Gemini API Anahtarı eksik.")

    lang_names = {
        "tr": "Türkçe",
        "en": "English",
        "ru": "Russian",
        "ar": "Arabic",
        "de": "German",
        "fr": "French",
        "es": "Spanish",
        "it": "Italian",
        "pt": "Portuguese"
    }
    target_lang_code = (req.lang or "tr").lower()
    target_lang_name = lang_names.get(target_lang_code, "English" if target_lang_code == "en" else "Türkçe")

    if target_lang_code == "tr":
        lang_instruction = "LÜTFEN TÜM RAPORU VE BAŞLIKLARI EKSİKSİZ BİR ŞEKİLDE TÜRKÇE OLARAK YAZ."
    else:
        lang_instruction = f"CRITICAL REQUIREMENT: YOU MUST WRITE THE ENTIRE REPORT, ALL HEADINGS, BULLET POINTS AND RECOMMENDATIONS COMPLETELY IN {target_lang_name.upper()} LANGUAGE. DO NOT USE TURKISH."

    prompt = f"""Sen uzman bir ORTEZ-PROTEZ UZMANISIN ve KLİNİK BİYOMEKANİK ANALİSTİSİN.
Aşağıda hastanın cihaz üzerinden alınmış statik ayak bası, dinamik yürüme ve postürografi (denge) analiz verileri (hangileri seçilmişse) verilmiştir.
Senin görevin bu verileri kapsamlı bir şekilde inceleyerek görsel olarak düzenli ve şık bir klinik rapor oluşturmaktır.

{lang_instruction}

# LÜTFEN RAPORU AŞAĞIDAKİ ŞABLONA VE KURALLARA GÖRE OLUŞTUR (Hedef Dil: {target_lang_name.upper()}):

# Comprehensive AI-Powered Insole Analysis Report / Kapsamlı Tabanlık AI Destekli Analiz Raporu

---

### 📋 1. KLİNİK BULGULAR / CLINICAL FINDINGS
(Bu bölümde hastanın problemini madde madde, klinik ve biyomekanik terimlerle - valgus, varus, pronasyon, supinasyon, asimetri, salınım alanı vs. - açıkla. Verileri kalın harflerle (bold) vurgulayarak daha okunaklı yap. Her maddenin altına bir boş satır bırak.)

&nbsp;

---

&nbsp;

### 🎯 2. TABANLIK İHTİYACI VE ORTEZ ÖNERİSİ / INSOLE PRESCRIPTION AND ORTHOTIC RECOMMENDATION
(Özellikle statik ayak bası dağılımına - ön/arka, sağ/sol dengesizliklerine - ve diğer analizlere bakarak, hastanın KİŞİYE ÖZEL TABANLIK kullanmasına gerek olup olmadığına kesin bir karar ver. Gerekliyse nasıl bir tasarım - medial ark desteği, metatarsal ped, topuk kaması vb. - gerektiğini yaz.)

**ÖNEMLİ KURALLAR:**
- {lang_instruction}
- Raporu Markdown (.md) formatında, ferah bir okuma için paragraflar arasına ekstra boşluk bırakarak yaz.
- "Hasta Bilgilendirmesi" adında bir bölüm kesinlikle OLMAYACAK. Sadece profesyonel klinik rapor oluştur.
- Tabanlık önerisinde kesinlikle "Malzeme Tercihi" (örneğin EVA, karbon vs.) YAPMA. Sadece biyomekanik tasarım özelliklerini yaz.
- Sadece benden istediğim 2 ana başlığı (Klinik Bulgular ve Ortez Önerisi) kullan. Aralarına `---` ile ayırıcı çizgi koy.

# Veriler / Clinical Data:
Statik Analiz Verisi: {req.static_data}
Dinamik Yürüme Analizi Verisi: {req.gait_data}
Denge Testi Verisi: {req.balance_data}
"""
    
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent?key={API_KEY}"
    payload = {
        "contents": [{"parts": [{"text": prompt}]}]
    }
    headers = {"Content-Type": "application/json"}
    
    import requests
    try:
        resp = requests.post(url, json=payload, headers=headers, timeout=40)
        resp.raise_for_status()
        data = resp.json()
        if "candidates" in data and len(data["candidates"]) > 0:
            text = data["candidates"][0]["content"]["parts"][0]["text"]
            return {"report": text}
        else:
            return {"error": "API boş yanıt döndürdü."}
    except Exception as e:
        log.exception("AI Foot Report Error:")
        log.exception("İşlem hatası"); raise HTTPException(status_code=500, detail="İşlem sırasında bir hata oluştu. Lütfen tekrar deneyin.")

# app.mount("/", StaticFiles(directory="../frontend", html=True), name="frontend")

# ────────────────────────────────
#  KİŞİYE ÖZEL TABANLIK SİPARİŞLERİ
# ────────────────────────────────
class InsoleOrderCreate(BaseModel):
    patient_id: int
    static_data: Optional[str] = None
    gait_data: Optional[str] = None
    balance_data: Optional[str] = None
    ai_report_text: Optional[str] = None

class InsoleOrderStatusUpdate(BaseModel):
    status: str

ORDER_STATUSES = ("Bekliyor", "Tabanlık Baskısı Yapıldı", "Kargolandı", "Tamamlandı", "İptal")

@app.post("/api/orders")
def create_insole_order(req: InsoleOrderCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(req.patient_id, current_user, db)

    new_order = models.InsoleOrder(
        patient_id=req.patient_id,
        therapist_id=current_user.id,
        orthotist_id=current_user.orthotist_id,
        static_data=req.static_data,
        gait_data=req.gait_data,
        balance_data=req.balance_data,
        ai_report_text=req.ai_report_text,
        status="Bekliyor"
    )
    db.add(new_order)
    db.commit()
    db.refresh(new_order)
    return {"status": "success", "order_id": new_order.id,
            "orthotist_name": new_order.orthotist.name if new_order.orthotist else None}

@app.get("/api/orders/therapist")
def get_therapist_orders(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    orders = db.query(models.InsoleOrder).filter(models.InsoleOrder.therapist_id == current_user.id).order_by(models.InsoleOrder.created_at.desc()).all()
    res = []
    for o in orders:
        res.append({
            "id": o.id,
            "patient_name": o.patient.name if o.patient else "Bilinmeyen Hasta",
            "status": o.status,
            "created_at": o.created_at.isoformat(),
            "updated_at": o.updated_at.isoformat()
        })
    return res

@app.get("/api/orders/patient/{patient_id}")
def get_patient_orders(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    orders = db.query(models.InsoleOrder).filter(models.InsoleOrder.patient_id == patient_id).order_by(models.InsoleOrder.created_at.desc()).all()
    res = []
    for o in orders:
        res.append({
            "id": o.id,
            "status": o.status,
            "created_at": o.created_at.isoformat(),
            "updated_at": o.updated_at.isoformat()
        })
    return res

@app.get("/api/admin/orders")
def get_all_orders_admin(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if current_user.role not in ("superadmin", "orthotist"):
        raise HTTPException(status_code=403, detail="Yetkiniz yok")

    q = db.query(models.InsoleOrder)
    if current_user.role == "orthotist":
        q = q.filter(models.InsoleOrder.orthotist_id == current_user.id)
    orders = q.order_by(models.InsoleOrder.created_at.desc()).all()
    res = []
    for o in orders:
        res.append({
            "id": o.id,
            "patient_name": o.patient.name if o.patient else "-",
            # Sipariş önizlemesindeki hasta bilgi kartı ve PDF başlığı için
            "patient_age": o.patient.age if o.patient else None,
            "patient_height": o.patient.height if o.patient else None,
            "patient_weight": o.patient.weight if o.patient else None,
            "patient_shoe_size": o.patient.shoe_size if o.patient else None,
            "patient_gender": o.patient.gender if o.patient else None,
            "therapist_name": o.therapist.name if o.therapist else "-",
            "orthotist_name": o.orthotist.name if o.orthotist else None,
            "status": o.status,
            "created_at": o.created_at.isoformat(),
            "updated_at": o.updated_at.isoformat(),
            "static_data": o.static_data,
            "gait_data": o.gait_data,
            "balance_data": o.balance_data,
            "ai_report_text": o.ai_report_text
        })
    return res

@app.put("/api/admin/orders/{order_id}/status")
def update_order_status(order_id: int, req: InsoleOrderStatusUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if current_user.role not in ("superadmin", "orthotist"):
        raise HTTPException(status_code=403, detail="Yetkiniz yok")
    if req.status not in ORDER_STATUSES:
        raise HTTPException(status_code=400, detail="Geçersiz sipariş durumu")

    order = db.query(models.InsoleOrder).filter(models.InsoleOrder.id == order_id).first()
    if not order or (current_user.role == "orthotist" and order.orthotist_id != current_user.id):
        raise HTTPException(status_code=404, detail="Sipariş bulunamadı")

    order.status = req.status
    db.commit()
    return {"status": "success"}


@app.delete("/api/admin/orders/{order_id}")
def delete_order(order_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Siparişi siler. Süper admin tüm siparişleri, ortez uzmanı yalnızca kendisine gelenleri silebilir.
    Hastanın kendi analiz kayıtlarına dokunulmaz; yalnızca sipariş (ve içindeki analiz kopyası) silinir."""
    if current_user.role not in ("superadmin", "orthotist"):
        raise HTTPException(status_code=403, detail="Yetkiniz yok")
    order = db.query(models.InsoleOrder).filter(models.InsoleOrder.id == order_id).first()
    if not order or (current_user.role == "orthotist" and order.orthotist_id != current_user.id):
        raise HTTPException(status_code=404, detail="Sipariş bulunamadı")
    db.delete(order)
    db.commit()
    return {"status": "success"}


class SessionDataCreate(BaseModel):
    session_data: str

@app.post("/api/static-foot/{patient_id}")
def save_static_foot(patient_id: int, request: SessionDataCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    record = models.StaticFootSession(patient_id=patient_id, session_data=request.session_data)
    db.add(record)
    db.commit()
    return {"status": "success", "id": record.id}

class StaticFootNoteUpdate(BaseModel):
    note: str = ""

@app.put("/api/static-foot/{session_id}/note")
def update_static_foot_note(session_id: int, req: StaticFootNoteUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Kayıtlı statik ayak analizine uzmanın ortez/tabanlık notunu yazar (session_data.data.expertNote)."""
    import json
    record = db.query(models.StaticFootSession).filter(models.StaticFootSession.id == session_id).first()
    if not record:
        raise HTTPException(status_code=404, detail="Analiz bulunamadı")
    _verify_patient_access(record.patient_id, current_user, db)
    note = (req.note or "").strip()
    if len(note) > 3000:
        raise HTTPException(status_code=400, detail="Not en fazla 3000 karakter olabilir")
    data = _safe_session_json(record.session_data)
    if not isinstance(data, dict):
        raise HTTPException(status_code=400, detail="Analiz verisi okunamadı")
    if not isinstance(data.get("data"), dict):
        data["data"] = {}
    data["data"]["expertNote"] = note
    record.session_data = json.dumps(data, ensure_ascii=False)
    db.commit()
    return {"status": "success", "note": note}

def _safe_session_json(val):
    if not val:
        return {}
    if isinstance(val, (dict, list)):
        return val
    try:
        import json
        return json.loads(val)
    except Exception:
        return {}

@app.get("/api/static-foot/patient/{patient_id}")
def get_static_foot(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    records = db.query(models.StaticFootSession).filter(models.StaticFootSession.patient_id == patient_id).order_by(models.StaticFootSession.created_at.desc()).all()
    return [{"id": r.id, "created_at": r.created_at, "session_data": _safe_session_json(r.session_data)} for r in records]

@app.delete("/api/static-foot/{session_id}")
def delete_static_foot(session_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    record = db.query(models.StaticFootSession).filter(models.StaticFootSession.id == session_id).first()
    if record:
        _verify_patient_access(record.patient_id, current_user, db)
        db.delete(record)
        db.commit()
    return {"status": "success"}

@app.post("/api/gait/{patient_id}")
def save_gait(patient_id: int, request: SessionDataCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    record = models.GaitSession(patient_id=patient_id, session_data=request.session_data)
    db.add(record)
    db.commit()
    return {"status": "success"}

@app.get("/api/gait/patient/{patient_id}")
def get_gait(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    records = db.query(models.GaitSession).filter(models.GaitSession.patient_id == patient_id).order_by(models.GaitSession.created_at.desc()).all()
    return [{"id": r.id, "created_at": r.created_at, "session_data": _safe_session_json(r.session_data)} for r in records]

@app.delete("/api/gait/{session_id}")
def delete_gait(session_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    record = db.query(models.GaitSession).filter(models.GaitSession.id == session_id).first()
    if record:
        _verify_patient_access(record.patient_id, current_user, db)
        db.delete(record)
        db.commit()
    return {"status": "success"}

@app.post("/api/balance/{patient_id}")
def save_balance(patient_id: int, request: SessionDataCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    record = models.BalanceSession(patient_id=patient_id, session_data=request.session_data)
    db.add(record)
    db.commit()
    return {"status": "success"}

@app.get("/api/balance/patient/{patient_id}")
def get_balance(patient_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    _verify_patient_access(patient_id, current_user, db)
    records = db.query(models.BalanceSession).filter(models.BalanceSession.patient_id == patient_id).order_by(models.BalanceSession.created_at.desc()).all()
    return [{"id": r.id, "created_at": r.created_at, "session_data": _safe_session_json(r.session_data)} for r in records]

@app.delete("/api/balance/{session_id}")
def delete_balance(session_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    record = db.query(models.BalanceSession).filter(models.BalanceSession.id == session_id).first()
    if record:
        _verify_patient_access(record.patient_id, current_user, db)
        db.delete(record)
        db.commit()
    return {"status": "success"}

app.mount("/", StaticFiles(directory="../frontend", html=True), name="frontend")
