import { describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { GET as openSession } from '@/app/api/sessions/[id]/route';
import { POST as recordSet } from '@/app/api/sessions/[id]/sets/route';
import { GET as exportBackup, POST as restoreBackup } from '@/app/api/backup/route';
import { executeWorkoutEditTool } from '@/lib/mcp/external-ai-workflow';
import { getLastPerformances } from '@/lib/last-performance';
import { blockKey, equipmentPerformanceKey } from '@/lib/exercise-blocks';

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const actAs = (id: string) => vi.mocked(getCurrentUserId).mockResolvedValue(id);
function json(body: unknown) {
  return new Request('http://testing.invalid/fixture', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

describe('combined-upstream data contracts (only synthetic data)', () => {
  it('distinguishes omitted, zero, half and whole RIR across reopen, retry, amend and restore', async () => {
    const source = await db.user.create({ data:{email:'source-contract@test.invalid',passwordHash:'stub'} });
    const target = await db.user.create({ data:{email:'target-contract@test.invalid',passwordHash:'stub'} });
    const exercise = await db.exercise.create({ data:{userId:source.id,name:'Synthetic squat',muscleGroup:'QUADS',category:'COMPOUND'} });
    const session = await db.session.create({ data:{userId:source.id,startedAt:new Date('2026-01-03T10:00:00Z')} });
    const props = { params: Promise.resolve({id:session.id}) };
    actAs(source.id);
    const rirValues = [undefined, 0, 0.5, 1];
    const payloads = rirValues.map((rir,i)=>({
      exerciseId:exercise.id,setNumber:i+1,weight:70,reps:8,notes:'set '+i,clientKey:'test-queued-'+i,
      ...(rir === undefined ? {} : { rir }),
    }));
    const savedIds:string[]=[];
    for(const payload of payloads){
      const response=await recordSet(json(payload),props);
      expect(response.status).toBe(201);
      savedIds.push((await response.json()).id);
    }
    const reopen = async () => {
      const result = await openSession(new Request('http://testing.invalid/fixture'),props);
      expect(result.status).toBe(200);
      const data = await result.json() as {sets:Array<{id:string; notes:string; reps:number; rir:number|null}>};
      return data.sets.sort((a,b)=>a.notes.localeCompare(b.notes));
    };
    expect((await reopen()).map((row)=>row.rir)).toEqual([null,0,0.5,1]);
    // The device got no POST acknowledgement before it went offline. The
    // unmodified upstream API must return the original key/ID after finish.
    await db.session.update({where:{id:session.id},data:{finishedAt:new Date('2026-01-03T11:00:00Z')}});
    for(const [i,payload] of payloads.entries()){
      const response=await recordSet(json(payload),props);
      expect(response.status).toBe(200);
      expect((await response.json()).id).toBe(savedIds[i]);
    }
    const editor = { userId:source.id, tokenId:'synthetic-fixture-key', scopes:['sessions:edit'] as const };
    const operation = { operationId:'fixture-reps-only', sessionId:session.id, sets:savedIds.map((id)=>({id,reps:9})) };
    const preview = await executeWorkoutEditTool(editor,operation,{dryRun:true});
    await executeWorkoutEditTool(editor,operation,{confirmed:true,previewToken:(preview as {previewToken:string}).previewToken});
    expect((await reopen()).map(({id,notes,reps,rir})=>({id,notes,reps,rir}))).toEqual(
      rirValues.map((rir,i)=>({id:savedIds[i],notes:'set '+i,reps:9,rir:rir??null})),
    );
    const backupResponse = await exportBackup();
    expect(backupResponse.status).toBe(200);
    const payload=await backupResponse.json();
    expect(payload.version).toBe(19);
    actAs(target.id);
    expect((await restoreBackup(json({payload,confirmReplace:true}))).status).toBe(200);
    const restored = await db.set.findMany({where:{session:{userId:target.id}},orderBy:{notes:'asc'},
      select:{notes:true,reps:true,rir:true}});
    expect(restored).toEqual(rirValues.map((rir,i)=>({notes:'set '+i,reps:9,rir:rir??null})));
    expect(await db.set.count({where:{id:{in:savedIds},session:{userId:source.id}}})).toBe(4);
  });

  it('does not cross machine or repeated-block load history', async () => {
    const owner=await db.user.create({data:{email:'history-machine@test.invalid',passwordHash:'stub'}});
    const exercise=await db.exercise.create({data:{userId:owner.id,name:'Machine row',muscleGroup:'BACK_WIDTH',category:'COMPOUND',equipmentType:'MACHINE'}});
    const gym=await db.gym.create({data:{userId:owner.id,name:'Synthetic gym'}});
    const a=await db.gymEquipment.create({data:{gymId:gym.id,name:'Cabled machine A',equipmentType:'MACHINE'}});
    const b=await db.gymEquipment.create({data:{gymId:gym.id,name:'Cabled machine B',equipmentType:'MACHINE'}});
    const session=await db.session.create({data:{userId:owner.id,gymId:gym.id,startedAt:new Date('2026-01-03T10:00:00Z'),finishedAt:new Date('2026-01-03T11:00:00Z')}});
    await db.set.createMany({data:[
      {sessionId:session.id,exerciseId:exercise.id,gymEquipmentId:a.id,setNumber:1,block:0,weight:40,reps:8,rir:0.5},
      {sessionId:session.id,exerciseId:exercise.id,gymEquipmentId:a.id,setNumber:1,block:1,weight:60,reps:8,rir:0.5},
      {sessionId:session.id,exerciseId:exercise.id,gymEquipmentId:b.id,setNumber:1,block:0,weight:100,reps:8,rir:0},
    ]});
    const targets = [
      {exerciseId:exercise.id,gymId:gym.id,gymEquipmentId:a.id,block:0,occurrences:2},
      {exerciseId:exercise.id,gymId:gym.id,gymEquipmentId:a.id,block:1,occurrences:2},
      {exerciseId:exercise.id,gymId:gym.id,gymEquipmentId:b.id,block:0,occurrences:2},
    ];
    const records=await getLastPerformances(owner.id,[],null,[],targets);
    expect(records.get(equipmentPerformanceKey(blockKey(exercise.id,0),a.id))?.sets).toEqual([{weight:40,reps:8,rir:0.5}]);
    expect(records.get(equipmentPerformanceKey(blockKey(exercise.id,1),a.id))?.sets).toEqual([{weight:60,reps:8,rir:0.5}]);
    expect(records.get(equipmentPerformanceKey(blockKey(exercise.id,0),b.id))?.sets).toEqual([{weight:100,reps:8,rir:0}]);
    expect(await getLastPerformances('different-user',[],null,[],targets)).toEqual(new Map());
  });
});
