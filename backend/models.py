from sqlalchemy.sql import func
from sqlalchemy import Column, Integer, String, Float, DateTime, ForeignKey, Text, Boolean
from sqlalchemy.orm import relationship
from datetime import datetime
from database import Base

class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    email = Column(String, unique=True, index=True, nullable=False)
    phone = Column(String, nullable=True)

    hashed_password = Column(String, nullable=False)
    role = Column(String, default="therapist")  # "superadmin", "therapist" veya "orthotist" (ortez-protez uzmanı)
    is_active = Column(Boolean, default=True)
    monthly_limit = Column(Integer, default=100)
    created_at = Column(DateTime, default=datetime.utcnow)
    # Fizyoterapistin tabanlık siparişlerini ileteceği ortez-protez uzmanı (users.id)
    orthotist_id = Column(Integer, ForeignKey("users.id"), nullable=True)

    patients = relationship("Patient", back_populates="owner")


class Patient(Base):
    __tablename__ = "patients"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    name = Column(String, index=True)
    age = Column(Integer)
    weight = Column(Float)
    height = Column(Float, default=0.0)
    shoe_size = Column(Float, default=0.0)
    gender = Column(String)
    phone = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    # KVKK: hekimin hastadan aydınlatma + açık rıza aldığını onayladığı an ve metin sürümü
    kvkk_consent_at = Column(DateTime, nullable=True)
    kvkk_text_version = Column(String, nullable=True)

    owner = relationship("User", back_populates="patients")
    analyses = relationship("PostureAnalysis", back_populates="patient", cascade="all, delete-orphan")
    foot_analyses = relationship("FootAnalysis", back_populates="patient", cascade="all, delete-orphan")
    spine_analyses = relationship("SpineAnalysis", back_populates="patient", cascade="all, delete-orphan")


class PostureAnalysis(Base):
    __tablename__ = "posture_analyses"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))

    front_image_path = Column(String, nullable=True)
    back_image_path = Column(String, nullable=True)
    left_image_path = Column(String, nullable=True)
    right_image_path = Column(String, nullable=True)

    analysis_data = Column(Text, nullable=True)
    clinical_notes = Column(Text, nullable=True)
    ai_report_text = Column(Text, nullable=True)

    created_at = Column(DateTime, default=datetime.utcnow)

    patient = relationship("Patient", back_populates="analyses")
    prescribed_exercises = relationship("PrescribedExercise", back_populates="analysis", cascade="all, delete-orphan")


class Exercise(Base):
    __tablename__ = "exercises"

    id = Column(Integer, primary_key=True, index=True)
    name = Column(String)
    category = Column(String)
    description = Column(Text)
    video_url = Column(String)
    category_id = Column(Integer)
    image_path = Column(String)


class PrescribedExercise(Base):
    __tablename__ = "prescribed_exercises"

    id = Column(Integer, primary_key=True, index=True)
    posture_analysis_id = Column(Integer, ForeignKey("posture_analyses.id"), nullable=True)
    scoliosis_analysis_id = Column(Integer, ForeignKey("scoliosis_analyses.id"), nullable=True)
    exercise_id = Column(Integer, ForeignKey("exercises.id"))
    
    sets = Column(String, default="3")
    reps = Column(String, default="12")
    
    exercise = relationship("Exercise")
    analysis = relationship("PostureAnalysis", back_populates="prescribed_exercises")


class ExerciseTranslation(Base):
    __tablename__ = "exercise_translations"

    id = Column(Integer, primary_key=True, index=True)
    exercise_id = Column(Integer, ForeignKey("exercises.id"), index=True)
    lang = Column(String(10), index=True)
    name = Column(String(255))
    category = Column(String(100), nullable=True)
    description = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)



class FootAnalysis(Base):
    __tablename__ = "foot_analyses"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))

    original_pdf_path = Column(String, nullable=True)
    ai_report_text = Column(Text, nullable=True)

    created_at = Column(DateTime, default=datetime.utcnow)

    patient = relationship("Patient", back_populates="foot_analyses")


class SpineAnalysis(Base):
    __tablename__ = "spine_analyses"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))

    back_image_path = Column(String, nullable=True)   # Arka (Koronal)
    side_image_path = Column(String, nullable=True)   # Yan (Sagital)

    coronal_data  = Column(Text, nullable=True)   # JSON: marker coords + deviations
    sagittal_data = Column(Text, nullable=True)   # JSON: angles (kyphosis, lordosis, FHP)
    ai_report_text = Column(Text, nullable=True)  # Gemini klinik raporu

    created_at = Column(DateTime, default=datetime.utcnow)

    patient = relationship("Patient", back_populates="spine_analyses")




class ScoliosisAnalysis(Base):
    __tablename__ = "scoliosis_analyses"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    image_path = Column(String, nullable=True)
    cobb_angle = Column(Float, nullable=True)
    curve_type = Column(String, nullable=True) # e.g. "C-Eğrisi", "S-Eğrisi"
    points_data = Column(String, nullable=True) # JSON string of marked points
    clinical_notes = Column(String, nullable=True)
    ai_report_text = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

class ScoliometerMeasurement(Base):
    __tablename__ = "scoliometer_measurements"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    
    thoracic_angle = Column(Float, nullable=True)  # Sırt bölgesi açısı (derece)
    lumbar_angle = Column(Float, nullable=True)    # Bel bölgesi açısı (derece)
    
    created_at = Column(DateTime, default=datetime.utcnow)

    patient = relationship("Patient")

class ScoliometerToken(Base):
    __tablename__ = "scoliometer_tokens"
    
    id = Column(Integer, primary_key=True, index=True)
    token = Column(String, unique=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    expires_at = Column(DateTime)
    is_used = Column(Boolean, default=False)

class FootScanToken(Base):
    __tablename__ = "foot_scan_tokens"
    
    id = Column(Integer, primary_key=True, index=True)
    token = Column(String, unique=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    expires_at = Column(DateTime)
    is_used = Column(Boolean, default=False)
    is_paired = Column(Boolean, default=False)

class FootScanMeasurement(Base):
    __tablename__ = "foot_scan_measurements"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"), nullable=True)  # Bireysel sipariş kullanıcıları için nullable
    token = Column(String, nullable=True, index=True)
    order_number = Column(String, nullable=True, index=True)  # Bireysel e-ticaret sipariş numarası (CBY-2026-xxxxx)
    
    right_foot_stl = Column(String, nullable=True)
    left_foot_stl = Column(String, nullable=True)
    arch_height_right = Column(Float, nullable=True)
    arch_height_left = Column(Float, nullable=True)
    foot_length_right = Column(Float, nullable=True)
    foot_length_left = Column(Float, nullable=True)
    notes = Column(String, nullable=True)
    
    created_at = Column(DateTime, default=datetime.utcnow)

    patient = relationship("Patient", foreign_keys=[patient_id])

class SimulationAnalysis(Base):
    __tablename__ = "simulation_analyses"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    cobb_angle = Column(Float, default=0.0)
    rotation_angle = Column(Float, default=0.0)
    torsion_angle = Column(Float, default=0.0)
    lateral_shift = Column(Float, default=0.0)
    start_vertebra = Column(String, default="")
    end_vertebra = Column(String, default="")
    measurement_method = Column(String, default="")
    created_at = Column(DateTime(timezone=True), server_default=func.now())

class InsoleOrder(Base):
    __tablename__ = "insole_orders"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    therapist_id = Column(Integer, ForeignKey("users.id"))
    # Siparişin iletildiği ortez-protez uzmanı (sipariş anındaki atama saklanır)
    orthotist_id = Column(Integer, ForeignKey("users.id"), nullable=True)
    
    status = Column(String, default="Bekliyor") # "Bekliyor", "Tabanlık Baskısı Yapıldı", "Kargolandı", "Tamamlandı", "İptal"
    
    static_data = Column(Text, nullable=True) # JSON snapshot of static foot analysis
    gait_data = Column(Text, nullable=True) # JSON snapshot of dynamic gait analysis
    balance_data = Column(Text, nullable=True) # JSON snapshot of balance analysis
    
    ai_report_text = Column(Text, nullable=True) # Any AI summary generated for this order
    
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    patient = relationship("Patient")
    therapist = relationship("User", foreign_keys=[therapist_id])
    orthotist = relationship("User", foreign_keys=[orthotist_id])

class StaticFootSession(Base):
    __tablename__ = "static_foot_sessions"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    session_data = Column(Text, nullable=False) # JSON data
    created_at = Column(DateTime, default=datetime.utcnow)

class GaitSession(Base):
    __tablename__ = "gait_sessions"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    session_data = Column(Text, nullable=False) # JSON data
    created_at = Column(DateTime, default=datetime.utcnow)

class BalanceSession(Base):
    __tablename__ = "balance_sessions"
    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"))
    session_data = Column(Text, nullable=False) # JSON data
    created_at = Column(DateTime, default=datetime.utcnow)


class AuditLog(Base):
    """KVKK erişim kaydı: hangi kullanıcı, hangi adrese, ne zaman, hangi sonuçla erişti."""
    __tablename__ = "audit_logs"

    id = Column(Integer, primary_key=True, index=True)
    user_id = Column(Integer, nullable=True, index=True)
    method = Column(String(8))
    path = Column(String(300), index=True)
    status = Column(Integer)
    ip = Column(String(64))
    created_at = Column(DateTime, default=datetime.utcnow, index=True)


class XRaySession(Base):
    """X-Ray (kamera) ölçüm seansı: test sonuçları hastanın kaydına bağlı saklanır (görüntüler saklanmaz)."""
    __tablename__ = "xray_sessions"

    id = Column(Integer, primary_key=True, index=True)
    patient_id = Column(Integer, ForeignKey("patients.id"), index=True)
    user_id = Column(Integer, nullable=True)
    height = Column(Float, nullable=True)
    notes = Column(Text, nullable=True)
    results = Column(Text)          # JSON: test sonuçları (görüntü içermez)
    created_at = Column(DateTime, default=datetime.utcnow, index=True)
