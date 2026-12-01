import fs from "fs";

// Read existing jobs
let jobs = JSON.parse(fs.readFileSync("/kaggle/working/motion_video/data/db/jobs.json", "utf8"));

// Create a new job with a different topic - "Solar System planets"
let newJob = {
  id: "solar-system-001",
  project_id: "solar-system-project-" + Date.now(),
  script_id: "solar-system-" + Date.now(),
  config_json: JSON.stringify({
    duration: 30,
    aspectRatio: "9:16",
    language: "en",
    voice: "en-US-female-1",
    animationTheme: "educational",
    subtitles: true,
    backgroundMusic: false,
    fps: 30,
    width: 1080,
    height: 1920
  }),
  created_at: new Date().toISOString().split("T")[0],
  updated_at: new Date().toISOString().split("T")[0],
  status: "pending",
  progress: 0,
  current_step: "pending",
  retry_count: 0,
  error: null,
  assets_json: null,
  scenes_completed: 0,
  scenes_total: 6
};

jobs.push(newJob);
fs.writeFileSync("/kaggle/working/motion_video/data/db/jobs.json", JSON.stringify(jobs, null, 2));
console.log("New job created:", newJob.id);
console.log("Status:", newJob.status, "progress:", newJob.progress, "step:", newJob.current_step);
console.log("Total jobs:", jobs.length);