-- Legacy sessions can record exercise membership without a training prescription.
ALTER TABLE "SessionExercise"
  ALTER COLUMN "targetSets" DROP NOT NULL,
  ALTER COLUMN "targetRepsMin" DROP NOT NULL,
  ALTER COLUMN "targetRepsMax" DROP NOT NULL,
  ALTER COLUMN "targetRIR" DROP NOT NULL,
  ALTER COLUMN "restSec" DROP NOT NULL;
