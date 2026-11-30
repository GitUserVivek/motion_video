import fs from "fs";

// Create a new job using the existing script_id for "building blocks of 3D shapes"
// but this will test the asset quality fixes with the updated prompts
let jobs = JSON.parse(fs.readFileSync("/kaggle/working/motion_video/data/db/jobs.json", "utf8"));

let newJob = {
  id: "solar-test-001",
  project_id: "solar-test-" + Date.now(),
  script_id: "6c8d09dc-e7e5-4e3e-b1be-e27027d448e4", // existing 3D shapes script
  config_json: JSON.stringify({
    duration: 40,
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
console.log("Script ID:", newJob.script_id);
console.log("Status:", newJob.status, "progress:", newJob.progress, "step:", newJob.current_step);
console.log("Total jobs:", jobs.length);