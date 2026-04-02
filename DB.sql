CREATE DATABASE IF NOT EXISTS goldenlife;
USE goldenlife;

CREATE TABLE IF NOT EXISTS applications (
  id INT AUTO_INCREMENT PRIMARY KEY,
  session_id VARCHAR(64) NOT NULL,
  user_id VARCHAR(64) NOT NULL,
  ic_name VARCHAR(128) NOT NULL,
  ooc_name VARCHAR(128) NOT NULL,
  ooc_age VARCHAR(16) NOT NULL,
  target_staff ENUM('ianis','bricheagg') NOT NULL,
  score INT NOT NULL,
  total INT NOT NULL,
  percentage INT NOT NULL,
  status ENUM('pending','accepted','rejected') DEFAULT 'pending',
  answers_json LONGTEXT,
  started_at DATETIME,
  finished_at DATETIME,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  KEY idx_target_staff (target_staff),
  KEY idx_session_id (session_id)
);