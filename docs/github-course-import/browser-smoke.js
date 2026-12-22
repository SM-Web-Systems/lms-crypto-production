async page => {
  const course = {id:'09ff3421-f61e-4952-82d1-a51c0f8f5ea3',title:'GitHub Browser Fixture',courseCode:'GITHUB-BROWSER-1',
    description:'Synthetic course',approvalStatus:'draft',sections:[{id:'fixture-section',title:'Getting started',
      items:[{id:'fixture-lesson',title:'Welcome from GitHub',type:'text',information:'<p>Fixture lesson.</p>'}]}]};
  let imported = false;
  await page.addInitScript(() => localStorage.setItem('lms_session_marker', 'synthetic-browser-session'));
  await page.unroute('**/api/v1/**');
  await page.route('**/api/v1/**', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const target = url.pathname.slice('/api/v1'.length);
    let data = [];
    if (target === '/auth/me') data = {id:'fixture-lecturer',name:'Synthetic lecturer',email:'fixture@example.invalid',
      role:'lecturer',rbacRoles:['instructor'],permissions:['course.create','course.manage','course.view'],
      workspaces:['lecturer'],defaultWorkspace:'lecturer',walletAddress:null,walletLinkingStatus:'none',authProvider:'local'};
    if (target === '/auth/github/connection') data = {
      enabled:true,connection:{login:'synthetic-creator'},backupOrg:'fixture-backups',installationUrl:null,templateUrl:null};
    if (target === '/auth/github/repositories') data = url.searchParams.has('installationId')
      ? {repositories:[{id:90,name:'fixture-course',owner:{login:'synthetic-creator'},private:true}],total_count:1}
      : {installations:[{id:71,account:{login:'synthetic-creator'}}],total_count:1};
    if (target === '/auth/github/imports') {
      if (request.postDataJSON().repositoryId !== 90) return route.fulfill({status:422,json:{success:false}});
      data = {id:'fixture-job',status:'queued',courseId:null};
    }
    if (target === '/auth/github/imports/fixture-job') {
      imported = true;
      data = {id:'fixture-job',status:'succeeded',courseId:course.id};
    }
    if (target === '/courses') data = { courses: imported ? [course] : [] };
    if (target === '/courses/' + course.id) data = course;
    if (target.endsWith('/tas')) data = {tas:[], canAssign:false};
    if (target === '/documents') data = {documents:[]};
    return route.fulfill({json:{success:true,data}});
  });
  await page.goto('http://127.0.0.1:35183/lecturer/course');
  await page.getByRole('button', {name:'Import from GitHub'}).waitFor({timeout:18000});
  await page.getByRole('button', {name:'Import from GitHub'}).click();
  await page.getByRole('combobox',{name:'GitHub account'}).selectOption('71');
  await page.getByRole('combobox',{name:'Course repository'}).selectOption('90');
  await page.getByRole('button',{name:'Import as draft'}).click();
  await page.getByRole('button',{name:'Open imported draft'}).click();
  await page.waitForURL('**/lecturer/course?course=' + course.id);
  await page.locator('input').filter({visible:true}).first().waitFor();
  const title = await page.locator('input').evaluateAll(inputs => inputs.some(input => input.value === 'GitHub Browser Fixture'));
  if (!title) throw new Error('The fixture course title is unavailable in the editor.');
  const lesson = await page.locator('input').evaluateAll(inputs => inputs.some(input => input.value === 'Welcome from GitHub'));
  if (!lesson) throw new Error('The fixture lesson is unavailable in the editor.');
  const viewer = await page.evaluate(() => ({width: innerWidth, pageWidth: document.documentElement.scrollWidth}));
  console.log(JSON.stringify({draftId: course.id, title, lesson, ...viewer}));
}
